import type { SQSBatchResponse, SQSEvent } from "aws-lambda";

// Process Lambda: placeholder so the stack can deploy (Step 4a). Real logic is Step 4g.
// Nothing reaches the queue until ingest enqueues (Step 4b), so this is never invoked yet.
export const handler = async (_event: SQSEvent): Promise<SQSBatchResponse> => {
  throw new Error("not implemented (Step 4g)");
};
