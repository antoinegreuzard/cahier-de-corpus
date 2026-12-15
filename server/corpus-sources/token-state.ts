import { base64url, decodeBase64url } from "./crypto.ts";
import type { OneDriveTokenState } from "./onedrive.ts";
import { CorpusSourceError, requireSource } from "./source.ts";

export type OneDriveTokenStorage = {
  load(): Promise<string | null | undefined>;
  replace(
    previous: string | null,
    encrypted: string,
    generation: number,
  ): Promise<boolean>;
};

export function encryptedOneDriveTokenState(options: {
  storage: OneDriveTokenStorage;
  key: string;
  context: string;
  initialToken?: string;
  authorizationGeneration?: string;
}): OneDriveTokenState {
  const {
    storage,
    context,
    initialToken,
    authorizationGeneration = "0",
  } = options;
  const generation = Number(authorizationGeneration);
  requireSource(
    Number.isSafeInteger(generation) &&
      generation >= 0 &&
      String(generation) === authorizationGeneration,
    "CORPUS_SOURCE_INVALID_ONEDRIVE_AUTHORIZATION_GENERATION",
  );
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
  // Generation zero preserves the format and authenticated data of existing tokens.
  const additionalData = encoder.encode(
    "onedrive-refresh-token\0" +
      context +
      (generation ? `\0${generation}` : ""),
  );
  const key = () =>
    crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ]);
  let loadedEnvelope: string | null = null;
  let replacingAuthorization = false;

  return {
    async load() {
      try {
        loadedEnvelope = (await storage.load()) ?? null;
        const envelope =
          loadedEnvelope &&
          /^(?:v1|v2\.([1-9]\d*))\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(
            loadedEnvelope,
          );
        requireSource(
          loadedEnvelope === null || envelope,
          "CORPUS_SOURCE_ONEDRIVE_TOKEN_UNREADABLE",
        );
        const storedGeneration = Number(envelope?.[1] ?? 0);
        requireSource(
          Number.isSafeInteger(storedGeneration),
          "CORPUS_SOURCE_ONEDRIVE_TOKEN_UNREADABLE",
        );
        requireSource(
          storedGeneration <= generation,
          "CORPUS_SOURCE_ONEDRIVE_AUTHORIZATION_OUTDATED",
        );
        replacingAuthorization = storedGeneration < generation;
        if (!envelope || replacingAuthorization) {
          requireSource(initialToken, "CORPUS_SOURCE_ONEDRIVE_TOKEN_REQUIRED");
          return initialToken;
        }
        const [, , nonce, ciphertext] = envelope;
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
          [
            "CORPUS_SOURCE_ONEDRIVE_TOKEN_REQUIRED",
            "CORPUS_SOURCE_ONEDRIVE_AUTHORIZATION_OUTDATED",
          ].includes(error.message)
        )
          throw error;
        throw new CorpusSourceError("CORPUS_SOURCE_ONEDRIVE_TOKEN_UNREADABLE");
      }
    },
    async save(token, previous) {
      if (!replacingAuthorization && token === previous) return;
      let replaced: boolean;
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
        const version = generation ? `v2.${generation}` : "v1";
        replaced = await storage.replace(
          loadedEnvelope,
          `${version}.${base64url(iv)}.${base64url(ciphertext)}`,
          generation,
        );
      } catch {
        throw new CorpusSourceError("CORPUS_SOURCE_TOKEN_STORAGE_FAILED");
      }
      // Another execution has already stored a newer authorization or token.
      requireSource(replaced, "CORPUS_SOURCE_UNAVAILABLE");
    },
  };
}
