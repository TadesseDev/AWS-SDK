// Partner simulator: signs and POSTs a payment.settled event.
//
//   WEBHOOK_URL=... WEBHOOK_SECRET=... npx tsx scripts/send-event.ts [--v2] [--twice] [--conflict] [--tamper] [--stale] [--no-sig]
//
// Get the secret with:
//   aws secretsmanager get-secret-value --secret-id <WebhookSecretName> --query SecretString --output text
import { randomUUID } from "node:crypto";
import { signPayload } from "../src/ingest/signature.ts";

const url = process.env.WEBHOOK_URL;
const secret = process.env.WEBHOOK_SECRET;
if (!url || !secret) throw new Error("set WEBHOOK_URL and WEBHOOK_SECRET");

const flags = new Set(process.argv.slice(2));
const id = process.env.EVENT_ID ?? `evt_${randomUUID()}`;
const common = { id, type: "payment.settled", occurred_at: new Date().toISOString() };
const data = { payment_id: `pay_${randomUUID().slice(0, 8)}`, currency: "GBP", account_ref: "ACC-12345678" };
const event = flags.has("--v2")
  ? { ...common, version: 2, data: { ...data, amount_minor: 1250, fees_minor: 35 } }
  : { ...common, version: 1, data: { ...data, amount: "12.50" } };

async function send(override?: object) {
  const body = JSON.stringify(override ?? event);
  const ts = Math.floor(Date.now() / 1000) - (flags.has("--stale") ? 3600 : 0);
  const headers: Record<string, string> = { "content-type": "application/json", "x-signature-timestamp": String(ts) };
  if (!flags.has("--no-sig")) headers["x-signature"] = signPayload(body, ts, secret!);
  const sent = flags.has("--tamper") ? body.replace("12.50", "99.99") : body;

  const res = await fetch(url!, { method: "POST", headers, body: sent });
  console.log(res.status, await res.text());
}

await send();
if (flags.has("--twice")) await send(); // same event ID: simulates a partner retry
if (flags.has("--conflict")) {
  // Same event ID, different content (correctly signed): should be rejected with 409.
  const changed = structuredClone(event) as { data: Record<string, unknown> };
  if ("amount" in changed.data) changed.data.amount = "99.99";
  else changed.data.amount_minor = 9999;
  await send(changed);
}
