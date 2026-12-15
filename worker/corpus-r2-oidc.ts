import { z } from "zod";

const issuer = "https://token.actions.githubusercontent.com";
const audience = "cahier-de-corpus-r2-copy";
export type CorpusR2GitHubEnvironment = {
  CORPUS_R2_GITHUB_REPOSITORY?: string;
  CORPUS_R2_GITHUB_REPOSITORY_ID?: string;
  CORPUS_R2_GITHUB_OWNER_ID?: string;
};
const ref = "refs/heads/main";
const environment = "production";
const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
const base64url = /^[A-Za-z0-9_-]+$/;

const headerSchema = z.object({
  alg: z.literal("RS256"),
  typ: z.literal("JWT"),
  kid: z.string().regex(base64url).max(128),
  crit: z.never().optional(),
});
const positiveInt = z.number().int().positive();
const identifier = z.string().regex(/^[1-9]\d{0,19}$/);
function claimsSchema({
  CORPUS_R2_GITHUB_REPOSITORY: repository,
  CORPUS_R2_GITHUB_REPOSITORY_ID: repositoryId,
  CORPUS_R2_GITHUB_OWNER_ID: ownerId,
}: CorpusR2GitHubEnvironment) {
  const match = /^([\w-]+)\/([\w.-]+)$/.exec(repository || "");
  if (
    !match ||
    !identifier.safeParse(repositoryId).success ||
    !identifier.safeParse(ownerId).success
  )
    return null;
  const [, owner, repo] = match;
  return z.object({
    iss: z.literal(issuer),
    aud: z.literal(audience),
    sub: z.literal(
      `repo:${owner}@${ownerId}/${repo}@${repositoryId}:environment:${environment}`,
    ),
    repository: z.literal(repository),
    repository_id: z.literal(repositoryId),
    repository_owner_id: z.literal(ownerId),
    ref: z.literal(ref),
    workflow_ref: z.literal(
      `${repository}/.github/workflows/corpus-r2-migration.yml@${ref}`,
    ),
    environment: z.literal(environment),
    event_name: z.enum(["schedule", "workflow_dispatch"]),
    iat: positiveInt,
    nbf: positiveInt,
    exp: positiveInt,
    run_id: identifier,
    run_attempt: identifier,
  });
}

const keySchema = z.object({
  kid: z.string().regex(base64url).max(128),
  alg: z.literal("RS256"),
  kty: z.literal("RSA"),
  use: z.literal("sig"),
  n: z.string().regex(base64url).min(342).max(1024),
  e: z.string().regex(base64url).max(12),
});
const keySetSchema = z.object({ keys: z.array(z.unknown()).max(32) });
let cachedKeys:
  { expiresAt: number; keys: z.infer<typeof keySetSchema>["keys"] } | undefined;

function decodeBase64url(value: string) {
  return Uint8Array.from(
    atob(value.replace(/-/g, "+").replace(/_/g, "/")),
    (c) => c.charCodeAt(0),
  );
}

function decodeJson(value: string): unknown {
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      decodeBase64url(value),
    ),
  );
}

async function signingKeys(fetchKeys: typeof fetch, now: number) {
  if (fetchKeys === fetch && cachedKeys && cachedKeys.expiresAt > now)
    return cachedKeys.keys;
  const response = await fetchKeys(`${issuer}/.well-known/jwks`, {
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return [];
  const { keys } = keySetSchema.parse(await response.json());
  if (fetchKeys === fetch) cachedKeys = { expiresAt: now + 5 * 60_000, keys };
  return keys;
}

export async function corpusR2WorkflowRun(
  request: Request,
  env: CorpusR2GitHubEnvironment,
  fetchKeys = fetch,
  now = Date.now(),
): Promise<string | null> {
  const authorization = request.headers.get("authorization");
  if (!authorization || authorization.length > 8192) return null;
  const match = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/i.exec(authorization);
  if (!match) return null;

  const [, encodedHeader, encodedClaims, encodedSignature] = match;
  try {
    const header = headerSchema.parse(decodeJson(encodedHeader));
    const schema = claimsSchema(env);
    if (!schema) return null;
    const claims = schema.parse(decodeJson(encodedClaims));
    const seconds = Math.floor(now / 1000);
    if (
      claims.iat > seconds + 30 ||
      claims.nbf > claims.iat ||
      claims.exp <= seconds ||
      claims.exp <= claims.iat ||
      claims.exp - claims.iat > 600
    )
      return null;

    const keys = await signingKeys(fetchKeys, now);
    for (const rawKey of keys) {
      const key = keySchema.safeParse(rawKey);
      if (!key.success || key.data.kid !== header.kid) continue;
      const publicKey = await crypto.subtle.importKey(
        "jwk",
        key.data,
        algorithm,
        false,
        ["verify"],
      );
      const valid = await crypto.subtle.verify(
        algorithm.name,
        publicKey,
        decodeBase64url(encodedSignature),
        new TextEncoder().encode(`${encodedHeader}.${encodedClaims}`),
      );
      return valid ? `${claims.run_id}:${claims.run_attempt}` : null;
    }
  } catch {
    // Neither malformed claims nor key fetch failures should disclose credentials.
  }
  return null;
}
