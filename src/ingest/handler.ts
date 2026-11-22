import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";
import { PartnerEvent, toPaymentSettled } from "../contracts/partner-events.ts";
import { getSecret } from "../lib/secrets.ts";
import { claimEvent, hashPayload } from "./idempotency.ts";
import { verifySignature } from "./signature.ts";

// Ingest Lambda: authenticate, validate, normalise, acknowledge.
// Cheapest checks first; nothing in the body is trusted until the signature passes.
// Unexpected errors are NOT caught: they become a 500 (the partner retries) and show up as Lambda errors.

const json = (statusCode: number, body: unknown): APIGatewayProxyResultV2 => ({
  statusCode,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

// Temporary until the structured logger (Step 6). Never pass the body or personal data here.
const log = (level: "info" | "warn", msg: string, fields: Record<string, unknown>) =>
  console[level](JSON.stringify({ level, msg, ...fields }));

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  const requestId = event.requestContext.requestId;

  // 1. Raw body, exactly as signed. API Gateway base64-encodes some payloads.
  const rawBody = event.isBase64Encoded
    ? Buffer.from(event.body ?? "", "base64").toString("utf8")
    : (event.body ?? "");

  // 2. Authenticate. Missing config throws inside (fail closed → 500).
  const secretArn = process.env.WEBHOOK_SECRET_ARN;
  if (!secretArn) throw new Error("WEBHOOK_SECRET_ARN not set");

  const verdict = verifySignature({
    rawBody,
    timestampHeader: event.headers["x-signature-timestamp"],
    signatureHeader: event.headers["x-signature"],
    secret: await getSecret(secretArn),
    nowSeconds: Math.floor(Date.now() / 1000),
  });
  if (!verdict.ok) {
    log("warn", "signature rejected", { requestId, reason: verdict.reason }); // reason in logs only
    return json(401, { error: "unauthorized" });
  }

  // 3. Parse.
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    log("warn", "invalid json", { requestId });
    return json(400, { error: "invalid_json" });
  }

  // 4. Validate against the contract. Issues describe the partner's own payload, so returning them is safe and helps onboarding.
  const parsed = PartnerEvent.safeParse(payload);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    log("warn", "contract violation", { requestId, issues });
    return json(400, { error: "invalid_event", issues });
  }

  // 5. Normalise to the internal shape.
  const payment = toPaymentSettled(parsed.data);

  // 6. Idempotency: one atomic claim per event ID.
  const claim = await claimEvent(payment.eventId, hashPayload(payment));

  if (claim.result === "conflict") {
    // Same ID, different content: never accept silently. 409 tells the partner it's their bug, not ours.
    log("warn", "event id conflict", { requestId, eventId: payment.eventId });
    return json(409, { error: "event_id_conflict", eventId: payment.eventId });
  }

  if (claim.result === "duplicate") {
    // A retry of something we already have. Answer exactly like the first time, so the partner stops retrying.
    // TODO Step 4: if claim.status is "pending" (claimed but never queued), enqueue it now instead of dropping it.
    log("info", "duplicate delivery", { requestId, eventId: payment.eventId, status: claim.status });
    return json(202, { eventId: payment.eventId });
  }

  // TODO Step 4: enqueue to SQS, then mark the claim "queued".

  // 7. Accepted = received and validated, not processed.
  log("info", "event accepted", { requestId, eventId: payment.eventId, sourceVersion: payment.sourceVersion });
  return json(202, { eventId: payment.eventId });
};
