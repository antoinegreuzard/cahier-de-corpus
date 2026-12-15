import { base64url, decodeBase64url } from "./crypto.ts";
import type { OneDriveTokenState } from "./onedrive.ts";
import { CorpusSourceError, requireSource } from "./source.ts";

export type OneDriveTokenStorage = {
  load(): Promise<string | null | undefined>;
  save(encrypted: string): Promise<void>;
};

export function encryptedOneDriveTokenState(options: {
  storage: OneDriveTokenStorage;
  key: string;
  context: string;
  initialToken?: string;
}): OneDriveTokenState {
  const { storage, context, initialToken } = options;
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = decodeBase64url(options.key);
    requireSource(
      bytes.length === 32,
      "CORPUS_SOURCE_INVALID_ONEDRIVE_STATE_KEY",
    );
  } catch {
    throw new CorpusSourceError("CORPUS_SOURCE_INVALID_ONEDRIVE_STATE_KEY");
  }
  const encoder = new TextEncoder();
  const additionalData = encoder.encode("onedrive-refresh-token\0" + context);
  const key = () =>
    crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ]);

  return {
    async load() {
      try {
        const envelope = await storage.load();
        if (envelope === null || envelope === undefined) {
          requireSource(initialToken, "CORPUS_SOURCE_ONEDRIVE_TOKEN_REQUIRED");
          return initialToken;
        }
        const [version, nonce, ciphertext, ...extra] = envelope.split(".");
        requireSource(
          version === "v1" && nonce && ciphertext && !extra.length,
          "CORPUS_SOURCE_ONEDRIVE_TOKEN_UNREADABLE",
        );
        const iv = decodeBase64url(nonce);
        requireSource(
          iv.length === 12,
          "CORPUS_SOURCE_ONEDRIVE_TOKEN_UNREADABLE",
        );
        const token = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: false,
        }).decode(
          await crypto.subtle.decrypt(
            { name: "AES-GCM", iv, additionalData },
            await key(),
            decodeBase64url(ciphertext),
          ),
        );
        requireSource(token, "CORPUS_SOURCE_ONEDRIVE_TOKEN_UNREADABLE");
        return token;
      } catch (error) {
        if (
          error instanceof CorpusSourceError &&
          error.message === "CORPUS_SOURCE_ONEDRIVE_TOKEN_REQUIRED"
        )
          throw error;
        throw new CorpusSourceError("CORPUS_SOURCE_ONEDRIVE_TOKEN_UNREADABLE");
      }
    },
    async save(token) {
      try {
        requireSource(token, "CORPUS_SOURCE_ONEDRIVE_TOKEN_REQUIRED");
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = new Uint8Array(
          await crypto.subtle.encrypt(
            { name: "AES-GCM", iv, additionalData },
            await key(),
            encoder.encode(token),
          ),
        );
        await storage.save(`v1.${base64url(iv)}.${base64url(ciphertext)}`);
      } catch {
        throw new CorpusSourceError("CORPUS_SOURCE_TOKEN_STORAGE_FAILED");
      }
    },
  };
}
