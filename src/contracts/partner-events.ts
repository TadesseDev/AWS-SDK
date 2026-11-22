import { z } from "zod";

// Partner event contract, schema-first and versioned.
//
// Rules we follow:
// - Additive, optional changes stay in the same version (tolerant reader: unknown fields are ignored, not rejected).
// - Breaking changes get a new version. v2 exists because v1 sent money as a decimal string; v2 sends integer minor units.
// - Everything is normalised to ONE internal shape, so code after ingest never branches on partner versions.

const envelope = {
  id: z.string().min(1).describe("Partner's unique event ID; our idempotency key"),
  type: z.literal("payment.settled"),
  occurred_at: z.iso.datetime(),
};

const currency = z.string().regex(/^[A-Z]{3}$/, "ISO 4217 code");

export const PaymentSettledV1 = z.object({
  ...envelope,
  version: z.literal(1),
  data: z.object({
    payment_id: z.string().min(1),
    amount: z.string().regex(/^\d+(\.\d{1,2})?$/, "decimal with up to 2 places, e.g. 12.50"),
    currency,
    account_ref: z.string().min(1), // personal data: never log it in full
  }),
});

export const PaymentSettledV2 = z.object({
  ...envelope,
  version: z.literal(2),
  data: z.object({
    payment_id: z.string().min(1),
    amount_minor: z.number().int().nonnegative(),
    fees_minor: z.number().int().nonnegative().default(0),
    currency,
    account_ref: z.string().min(1),
  }),
});

export const PartnerEvent = z.discriminatedUnion("version", [PaymentSettledV1, PaymentSettledV2]);
export type PartnerEvent = z.infer<typeof PartnerEvent>;

/** The one shape the rest of the system uses. Money is always integer minor units. */
export interface PaymentSettled {
  eventId: string;
  paymentId: string;
  amountMinor: number;
  feesMinor: number;
  currency: string;
  accountRef: string;
  occurredAt: string;
  sourceVersion: 1 | 2;
}

/** "12.5" → 1250. String arithmetic, never parseFloat: 0.29 * 100 is 28.999999999999996. */
function decimalToMinor(amount: string): number {
  const [whole = "0", fraction = ""] = amount.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

export function toPaymentSettled(event: PartnerEvent): PaymentSettled {
  const common = {
    eventId: event.id,
    paymentId: event.data.payment_id,
    currency: event.data.currency,
    accountRef: event.data.account_ref,
    occurredAt: event.occurred_at,
  };

  // Switching on the discriminant narrows the type, and the `never` check makes adding v3 a compile error here.
  switch (event.version) {
    case 1:
      return { ...common, amountMinor: decimalToMinor(event.data.amount), feesMinor: 0, sourceVersion: 1 };
    case 2:
      return { ...common, amountMinor: event.data.amount_minor, feesMinor: event.data.fees_minor, sourceVersion: 2 };
    default: {
      const unreachable: never = event;
      throw new Error(`unsupported version: ${JSON.stringify(unreachable)}`);
    }
  }
}
