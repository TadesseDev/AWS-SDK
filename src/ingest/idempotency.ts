import { createHash } from "node:crypto";
import { ConditionalCheckFailedException, DynamoDBClient, PutItemCommand } from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import type { PaymentSettled } from "../contracts/partner-events.ts";

// Idempotency helpers (Step 3).
//
// The event ID tells us "have we seen this event?". The payload hash tells us
// "is it the SAME event?", so we can tell a harmless retry from a partner reusing
// an ID for different data (which must never be silently accepted).

/**
 * Content fingerprint of a normalised event.
 *
 * Why the normalised event and not the raw body:
 *   a partner retry may re-serialise the JSON (different key order or whitespace).
 *   Hashing the raw bytes would then flag a genuine retry as a conflict.
 *
 * Why `sourceVersion` is excluded:
 *   the same event re-sent as v2 during a partner's migration is still the same event;
 *   only the business content should decide equality.
 *
 * Plain SHA-256, not HMAC: this compares content, it does not prove who sent it,
 * so no secret is involved.
 */
export function hashPayload(payment: PaymentSettled): string {
  const { sourceVersion: _ignored, ...content } = payment;

  // Sorted keys give a canonical string. Passing the key list as JSON.stringify's
  // "replacer" both orders and whitelists the keys. Fine here because PaymentSettled
  // is flat; nested objects would need a recursive sort.
  const canonical = JSON.stringify(content, Object.keys(content).sort());

  return createHash("sha256").update(canonical).digest("hex");
}

// ---------------------------------------------------------------------------
// claimEvent: atomic "first time seen?" check
// ---------------------------------------------------------------------------

/** `pending` = claimed, not yet on the queue. `queued` = handed to SQS (set in Step 4). */
export type ClaimStatus = "pending" | "queued";

export type ClaimResult =
  | { result: "new" } //                              first delivery: go ahead
  | { result: "duplicate"; status: ClaimStatus } //   same ID, same content: a retry
  | { result: "conflict" }; //                        same ID, different content: reject

// Keep rows longer than the partner's maximum retry window, or a late retry looks "new".
const TTL_SECONDS = 7 * 24 * 60 * 60;

// Created once per execution environment and reused across warm invocations.
const defaultClient = new DynamoDBClient({});

export interface ClaimOptions {
  tableName?: string; // defaults to PROCESSED_EVENTS_TABLE
  client?: DynamoDBClient; // injectable for tests
  nowMs?: number; // injectable clock for tests
}

/**
 * Record the event as seen, in ONE conditional write.
 *
 * Why a conditional write and not "GetItem, then PutItem if missing":
 *   two deliveries arriving at the same moment would both read "missing" and both
 *   proceed. The condition is evaluated by DynamoDB atomically, so exactly one
 *   write wins and every other attempt gets ConditionalCheckFailedException.
 */
export async function claimEvent(eventId: string, payloadHash: string, opts: ClaimOptions = {}): Promise<ClaimResult> {
  const tableName = opts.tableName ?? process.env.PROCESSED_EVENTS_TABLE;
  if (!tableName) throw new Error("PROCESSED_EVENTS_TABLE not set"); // misconfiguration → 500, fail closed

  const client = opts.client ?? defaultClient;
  const now = opts.nowMs ?? Date.now();

  try {
    await client.send(
      new PutItemCommand({
        TableName: tableName,
        Item: marshall({
          pk: eventId,
          payloadHash,
          status: "pending" satisfies ClaimStatus,
          receivedAt: new Date(now).toISOString(),
          expiresAt: Math.floor(now / 1000) + TTL_SECONDS, // TTL must be epoch SECONDS, or DynamoDB ignores it
        }),
        // Only write if no row with this key exists yet.
        ConditionExpression: "attribute_not_exists(pk)",
        // On failure, return the existing row inside the error: no second GetItem call,
        // and no race between the failed write and a separate read.
        ReturnValuesOnConditionCheckFailure: "ALL_OLD",
      }),
    );
    return { result: "new" };
  } catch (err) {
    // Anything other than "already exists" (throttling, permissions, network) is not ours
    // to interpret: rethrow, the handler returns 500 and the partner retries.
    if (!(err instanceof ConditionalCheckFailedException)) throw err;

    // The row comes back in DynamoDB's attribute format ({ S: "..." }); unmarshall makes it a plain object.
    const existing = err.Item ? unmarshall(err.Item) : undefined;

    // Defensive: if the old row is somehow missing, treat as conflict rather than guess "duplicate".
    if (!existing || existing.payloadHash !== payloadHash) return { result: "conflict" };

    return { result: "duplicate", status: existing.status as ClaimStatus };
  }
}
