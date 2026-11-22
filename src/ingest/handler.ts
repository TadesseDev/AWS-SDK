import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";

// Ingest Lambda — YOU implement this (Step 2).
//
// Flow (cheapest checks first; nothing is trusted until the signature passes):
//   1. Raw body: API Gateway may base64-encode it (event.isBase64Encoded). Decode before verifying.
//   2. verifySignature(...) with getSecret(process.env.WEBHOOK_SECRET_ARN!)   → 401 on failure (log the reason, don't return it)
//   3. JSON.parse                                                             → 400 on failure
//   4. PartnerEvent.safeParse                                                 → 400 with zod issues (safe: they're about the partner's own payload)
//   5. toPaymentSettled                                                       → internal shape
//   6. (Step 3: idempotency)  (Step 4: send to SQS)
//   7. 202 Accepted with { eventId } — "received", not "processed"
//
// Headers arrive lower-cased in HTTP API (payload v2).

export const handler = async (_event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  return { statusCode: 501, body: "not implemented" };
};
