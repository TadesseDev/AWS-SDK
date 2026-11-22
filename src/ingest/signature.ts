// Webhook signature verification.
//
// Partner sends:
//   x-signature-timestamp: <unix seconds>
//   x-signature:           v1=<hex HMAC-SHA256 of `${timestamp}.${rawBody}` with the shared secret>
import { createHmac, timingSafeEqual } from "node:crypto";

export type VerifyResult =
  | { ok: true }
  | { ok: false; reason: "missing_headers" | "malformed" | "stale_timestamp" | "bad_signature" };

export interface VerifyInput {
  rawBody: string;
  timestampHeader: string | undefined;
  signatureHeader: string | undefined;
  secret: string;
  nowSeconds: number; // injected so tests control time
  toleranceSeconds?: number; // default 300
}

const TIMESTAMP_FORMAT = /^\d+$/;
const SIGNATURE_FORMAT = /^v1=([0-9a-f]+)$/i;

/** Single source of truth for the signed string. `timestamp` is signed exactly as sent. */
function computeHmacHex(timestamp: string, rawBody: string, secret: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
}

export function verifySignature(input: VerifyInput): VerifyResult {
  // Misconfiguration is a bug, not a bad request: throw so it surfaces as a 500 + alarm.
  if (!input.secret) throw new Error("webhook secret not configured");

  const { timestampHeader, signatureHeader } = input;
  if (!timestampHeader || !signatureHeader) return { ok: false, reason: "missing_headers" };

  const signatureMatch = SIGNATURE_FORMAT.exec(signatureHeader);
  if (!TIMESTAMP_FORMAT.test(timestampHeader) || !signatureMatch) return { ok: false, reason: "malformed" };

  const tolerance = input.toleranceSeconds ?? 300;
  if (Math.abs(input.nowSeconds - Number(timestampHeader)) > tolerance) {
    return { ok: false, reason: "stale_timestamp" };
  }

  // Compare decoded bytes (case-insensitive hex). timingSafeEqual throws on unequal lengths, so check first.
  const expected = Buffer.from(computeHmacHex(timestampHeader, input.rawBody, input.secret), "hex");
  const received = Buffer.from(signatureMatch[1]!, "hex");
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    return { ok: false, reason: "bad_signature" };
  }

  return { ok: true };
}

/** Helper for tests and the partner simulator: produces the header value. */
export function signPayload(rawBody: string, timestamp: number, secret: string): string {
  return `v1=${computeHmacHex(String(timestamp), rawBody, secret)}`;
}
