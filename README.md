# Partner Gateway Lab

A small, throwaway AWS lab: an event-driven partner integration gateway, built to practise
serverless (Lambda) and containerised (ECS Fargate) workloads, designed for failure.

Everything is in one CDK stack in `us-east-1`. **Run `npm run destroy` when done.**

```
Partner ──POST webhook──> API Gateway ─> Lambda "ingest"
                                           verify signature + timestamp, validate zod contract,
                                           idempotency (DynamoDB conditional put), enqueue, 202
                          SQS ─> Lambda "process"
                                           call a third-party API (Greenhouse public jobs API),
                                           retries + backoff + jitter, error classification,
                                           partial batch failures → DLQ
                          DLQ ─> CloudWatch alarm ─> runbook + redrive
Containerised track: the same worker as an ECS Fargate service polling SQS
```

## Step 0: AWS setup (you)

1. Install the AWS CLI v2 (Fedora: `sudo dnf install awscli2`, or the official installer).
2. Create a lab-only identity (IAM Identity Center user, or an IAM user with access keys) and a profile:
   `aws configure sso --profile lab` (or `aws configure --profile lab`).
3. Verify: `aws sts get-caller-identity --profile lab`.
4. Billing: in the console, set a monthly **budget with an email alert** (e.g. $10).
5. Bootstrap CDK once per account/region: `AWS_PROFILE=lab npx cdk bootstrap`.

## Steps

| # | What | Who writes the core |
|---|---|---|
| 1 | Webhook signature verification (HMAC, timestamp window, timing-safe compare) | you, against `test/signature.test.ts` |
| 2 | Event contract with zod (versioned v1/v2) + ingest Lambda + API Gateway | you: handler; Claude: CDK wiring |
| 3 | Idempotency with DynamoDB conditional writes; deliver the same event twice | you |
| 4 | SQS + process Lambda, error classifier, retries, partial batch failures, DLQ | you: classifier + handler |
| 5 | Deploy, then break it on purpose: bad signature, duplicate, poison message, 429 | together |
| 6 | Observability: structured logs, correlation IDs, PII redaction, metrics, alarm, runbook | you: redaction + runbook |
| 7 | Same worker on ECS Fargate; compare with Lambda | Claude: Dockerfile/CDK; you: decisions |
| 8 | EKS on paper + mock interview | together |

## Step 1 spec: signature

- Headers: `x-signature-timestamp: <unix seconds>`, `x-signature: v1=<hex>`.
- Signature = HMAC-SHA256 over `` `${timestamp}.${rawBody}` `` with the shared secret, hex encoded.
- Reasons: `missing_headers` (either header absent), `malformed` (no `v1=` prefix, non-hex, or non-numeric timestamp),
  `stale_timestamp` (more than `toleranceSeconds`, default 300, away from now, either direction),
  `bad_signature` (anything else that does not match, including wrong length).
- Compare with a constant-time function, and make sure it cannot throw on length mismatch.

Run `npm run test:watch` and make the tests green.
