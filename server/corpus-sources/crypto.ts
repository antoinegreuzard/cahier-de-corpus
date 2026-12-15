import { requireSource } from "./source.ts";

export function base64url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export function decodeBase64(value: string) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

export function decodeBase64url(value: string) {
  requireSource(/^[A-Za-z0-9_-]+$/.test(value), "CORPUS_SOURCE_INVALID_SECRET");
  return decodeBase64(value.replace(/-/g, "+").replace(/_/g, "/"));
}
