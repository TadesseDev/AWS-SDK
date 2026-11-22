import { describe, expect, it } from "vitest";
import { PartnerEvent, toPaymentSettled } from "../src/contracts/partner-events.ts";

const base = { id: "evt_1", type: "payment.settled", occurred_at: "2026-11-22T10:00:00Z" };
const data = { payment_id: "pay_1", currency: "GBP", account_ref: "ACC-12345678" };

describe("contract", () => {
  it("accepts v1 and v2, ignores unknown fields (tolerant reader)", () => {
    expect(PartnerEvent.safeParse({ ...base, version: 1, data: { ...data, amount: "12.50" }, extra: true }).success).toBe(true);
    expect(PartnerEvent.safeParse({ ...base, version: 2, data: { ...data, amount_minor: 1250 } }).success).toBe(true);
  });

  it("rejects unknown versions and bad money", () => {
    expect(PartnerEvent.safeParse({ ...base, version: 3, data }).success).toBe(false);
    expect(PartnerEvent.safeParse({ ...base, version: 1, data: { ...data, amount: "12.505" } }).success).toBe(false);
    expect(PartnerEvent.safeParse({ ...base, version: 2, data: { ...data, amount_minor: 12.5 } }).success).toBe(false);
  });
});

describe("toPaymentSettled", () => {
  const v1 = (amount: string) => PartnerEvent.parse({ ...base, version: 1, data: { ...data, amount } });

  it("converts v1 decimal strings to minor units exactly", () => {
    expect(toPaymentSettled(v1("12.50")).amountMinor).toBe(1250);
    expect(toPaymentSettled(v1("12.5")).amountMinor).toBe(1250);
    expect(toPaymentSettled(v1("12")).amountMinor).toBe(1200);
    expect(toPaymentSettled(v1("0.29")).amountMinor).toBe(29); // parseFloat("0.29") * 100 = 28.999999999999996
  });

  it("maps v1 and v2 to the same internal shape", () => {
    const fromV1 = toPaymentSettled(v1("12.50"));
    const fromV2 = toPaymentSettled(PartnerEvent.parse({ ...base, version: 2, data: { ...data, amount_minor: 1250 } }));
    expect({ ...fromV1, sourceVersion: 0 }).toEqual({ ...fromV2, sourceVersion: 0 });
    expect(fromV1).toMatchObject({ eventId: "evt_1", paymentId: "pay_1", feesMinor: 0, currency: "GBP", sourceVersion: 1 });
    expect(fromV2.sourceVersion).toBe(2);
  });
});
