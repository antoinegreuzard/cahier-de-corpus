import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { z } from "zod";

const shape = z
  .object({
    provider: z.enum(["github", "google"]),
    verifier: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
    nonce: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
    binding: z.string().regex(/^[a-f0-9]{64}$/),
    expires: z.number().int().positive(),
  })
  .strict();
export type SealedLoginState = z.infer<typeof shape>;

// Domain-separated key; no new deployment secret. The application key never
// leaves this backend. Rotating it invalidates pending states, as for sessions.
export function oauthState(secret: string) {
  const key = createHash("sha256")
    .update("cahier-de-corpus:oauth-state:v1\0")
    .update(secret)
    .digest();
  return {
    seal(value: SealedLoginState) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const encrypted = Buffer.concat([
        cipher.update(JSON.stringify(shape.parse(value)), "utf8"),
        cipher.final(),
      ]);
      return (
        "v1." +
        Buffer.concat([iv, encrypted, cipher.getAuthTag()]).toString(
          "base64url",
        )
      );
    },
    open(value: string): SealedLoginState {
      if (value.length > 1024 || !/^v1\.[A-Za-z0-9_-]+$/.test(value))
        throw new Error("Session OAuth invalide.");
      const bytes = Buffer.from(value.slice(3), "base64url");
      if (bytes.length < 29 || bytes.toString("base64url") !== value.slice(3))
        throw new Error("Session OAuth invalide.");
      const decipher = createDecipheriv(
        "aes-256-gcm",
        key,
        bytes.subarray(0, 12),
      );
      decipher.setAuthTag(bytes.subarray(-16));
      const plaintext = Buffer.concat([
        decipher.update(bytes.subarray(12, -16)),
        decipher.final(),
      ]);
      return shape.parse(JSON.parse(plaintext.toString("utf8")));
    },
  };
}
