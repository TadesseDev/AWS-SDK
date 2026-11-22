import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";

// Created once per Lambda execution environment (outside the handler), so warm invocations reuse it.
const client = new SecretsManagerClient({});
const cache = new Map<string, { value: string; expiresAt: number }>();
const TTL_MS = 5 * 60_000; // re-fetch every 5 min so a rotated secret is picked up without a redeploy

export async function getSecret(secretId: string): Promise<string> {
  const hit = cache.get(secretId);
  if (hit && hit.expiresAt > Date.now()) return hit.value;

  const res = await client.send(new GetSecretValueCommand({ SecretId: secretId }));
  if (!res.SecretString) throw new Error(`secret ${secretId} has no string value`);
  cache.set(secretId, { value: res.SecretString, expiresAt: Date.now() + TTL_MS });
  return res.SecretString;
}
