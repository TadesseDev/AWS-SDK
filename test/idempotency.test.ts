import { ConditionalCheckFailedException, type DynamoDBClient, type PutItemCommand } from "@aws-sdk/client-dynamodb";
import { unmarshall } from "@aws-sdk/util-dynamodb";
import { describe, expect, it } from "vitest";
import { claimEvent, hashPayload } from "../src/ingest/idempotency.ts";
import type { PaymentSettled } from "../src/contracts/partner-events.ts";

// In-memory stand-in for DynamoDB that honours `attribute_not_exists(pk)` atomically,
// the way the real service does. Only PutItem is needed.
function fakeDynamo() {
  const rows = new Map<string, Record<string, unknown>>();
  const client = {
    async send(cmd: PutItemCommand) {
      const { Item } = cmd.input;
      const item = unmarshall(Item!);
      const pk = item.pk as string;
      await Promise.resolve(); // yield, so concurrent calls genuinely interleave
      const existing = rows.get(pk);
      if (existing) {
        throw new ConditionalCheckFailedException({
          message: "The conditional request failed",
          $metadata: {},
          Item: Item && cmd.input.ReturnValuesOnConditionCheckFailure === "ALL_OLD" ? toAttr(existing) : undefined,
        });
      }
      rows.set(pk, item);
      return {};
    },
  };
  return { client: client as unknown as DynamoDBClient, rows };
}
// Re-marshall a stored row the way DynamoDB returns it in the error.
const toAttr = (row: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "number" ? { N: String(v) } : { S: String(v) }]));

const payment: PaymentSettled = {
  eventId: "evt_1",
  paymentId: "pay_1",
  amountMinor: 1250,
  feesMinor: 0,
  currency: "GBP",
  accountRef: "ACC-1",
  occurredAt: "2026-11-22T10:00:00Z",
  sourceVersion: 1,
};
const opts = (client: DynamoDBClient) => ({ client, tableName: "t", nowMs: 1_700_000_000_000 });

describe("claimEvent", () => {
  it("first delivery is new and stores a pending row with a TTL in epoch seconds", async () => {
    const { client, rows } = fakeDynamo();
    expect(await claimEvent("evt_1", hashPayload(payment), opts(client))).toEqual({ result: "new" });
    expect(rows.get("evt_1")).toMatchObject({ status: "pending", expiresAt: 1_700_000_000 + 7 * 24 * 3600 });
  });

  it("the same event delivered twice is a duplicate, not processed again", async () => {
    const { client } = fakeDynamo();
    const hash = hashPayload(payment);
    await claimEvent("evt_1", hash, opts(client));
    expect(await claimEvent("evt_1", hash, opts(client))).toEqual({ result: "duplicate", status: "pending" });
  });

  it("two deliveries at the same moment: exactly one wins", async () => {
    const { client } = fakeDynamo();
    const hash = hashPayload(payment);
    const results = await Promise.all(Array.from({ length: 5 }, () => claimEvent("evt_1", hash, opts(client))));
    expect(results.filter((r) => r.result === "new")).toHaveLength(1);
    expect(results.filter((r) => r.result === "duplicate")).toHaveLength(4);
  });

  it("same ID with different content is a conflict", async () => {
    const { client } = fakeDynamo();
    await claimEvent("evt_1", hashPayload(payment), opts(client));
    const tampered = hashPayload({ ...payment, amountMinor: 999_999 });
    expect(await claimEvent("evt_1", tampered, opts(client))).toEqual({ result: "conflict" });
  });

  it("rethrows errors that are not 'already exists' (e.g. throttling)", async () => {
    const client = { send: async () => { throw new Error("ProvisionedThroughputExceededException"); } } as unknown as DynamoDBClient;
    await expect(claimEvent("evt_1", "h", opts(client))).rejects.toThrow("ProvisionedThroughputExceededException");
  });
});

describe("hashPayload", () => {
  it("ignores key order and source version, but not content", () => {
    const reordered = { sourceVersion: 2, currency: "GBP", amountMinor: 1250, eventId: "evt_1", accountRef: "ACC-1", feesMinor: 0, occurredAt: payment.occurredAt, paymentId: "pay_1" } as const;
    expect(hashPayload(reordered)).toBe(hashPayload(payment));
    expect(hashPayload({ ...payment, amountMinor: 1 })).not.toBe(hashPayload(payment));
  });
});
