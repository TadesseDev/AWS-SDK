import { describe, expect, it } from "vitest";
import { signPayload, verifySignature } from "../src/ingest/signature.ts";

const secret = "test-secret";
const body = JSON.stringify({ id: "evt_123", type: "payment.settled", version: 1 });
const now = 1_700_000_000;

const valid = () => ({
  rawBody: body,
  timestampHeader: String(now),
  signatureHeader: signPayload(body, now, secret),
  secret,
  nowSeconds: now,
});

describe("verifySignature", () => {
  it("accepts a correctly signed request", () => {
    expect(verifySignature(valid())).toEqual({ ok: true });
  });

  it("signature header has the v1=<hex> format", () => {
    expect(signPayload(body, now, secret)).toMatch(/^v1=[0-9a-f]{64}$/);
  });

  it("rejects missing headers", () => {
    expect(verifySignature({ ...valid(), signatureHeader: undefined })).toEqual({ ok: false, reason: "missing_headers" });
    expect(verifySignature({ ...valid(), timestampHeader: undefined })).toEqual({ ok: false, reason: "missing_headers" });
  });

  it("rejects malformed headers", () => {
    expect(verifySignature({ ...valid(), signatureHeader: "sha256=abc" })).toEqual({ ok: false, reason: "malformed" });
    expect(verifySignature({ ...valid(), timestampHeader: "yesterday" })).toEqual({ ok: false, reason: "malformed" });
  });

  it("rejects a tampered body", () => {
    expect(verifySignature({ ...valid(), rawBody: body.replace("settled", "refunded") })).toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  it("rejects the wrong secret", () => {
    expect(verifySignature({ ...valid(), secret: "other" })).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects replays outside the tolerance window, in both directions", () => {
    expect(verifySignature({ ...valid(), nowSeconds: now + 301 })).toEqual({ ok: false, reason: "stale_timestamp" });
    expect(verifySignature({ ...valid(), nowSeconds: now - 301 })).toEqual({ ok: false, reason: "stale_timestamp" });
    expect(verifySignature({ ...valid(), nowSeconds: now + 299 })).toEqual({ ok: true });
  });

  it("rejects non-hex signatures and lenient number formats as malformed", () => {
    expect(verifySignature({ ...valid(), signatureHeader: "v1=" + "z".repeat(64) })).toEqual({ ok: false, reason: "malformed" });
    for (const ts of [" 1700000000", "1.7e9", "0x6553F100", "-5", "1.5"]) {
      expect(verifySignature({ ...valid(), timestampHeader: ts })).toEqual({ ok: false, reason: "malformed" });
    }
  });

  it("accepts uppercase hex", () => {
    expect(verifySignature({ ...valid(), signatureHeader: "v1=" + signPayload(body, now, secret).slice(3).toUpperCase() })).toEqual({ ok: true });
  });

  it("throws (fails closed) when the secret is not configured", () => {
    expect(() => verifySignature({ ...valid(), secret: "" })).toThrow("webhook secret not configured");
  });

  it("does not throw on a signature of the wrong length", () => {
    expect(verifySignature({ ...valid(), signatureHeader: "v1=deadbeef" })).toEqual({ ok: false, reason: "bad_signature" });
  });
});
