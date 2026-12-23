import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { IncomingHttpHeaders } from "node:http";

export const RELAY_CLIENT_ADDRESS_HEADER = "x-cahier-client-address";
export const RELAY_CLIENT_SIGNATURE_HEADER = "x-cahier-client-signature";

const secretPattern = /^[a-f0-9]{64}$/;
const signaturePattern = /^[a-f0-9]{64}$/;

function validSecret(secret: string) {
  return secretPattern.test(secret);
}

function signature(address: string, secret: string) {
  return createHmac("sha256", Buffer.from(secret, "hex"))
    .update(`cahier-relay-v1\0${address}`)
    .digest("hex");
}

function loopback(address: string) {
  return (
    address === "::1" ||
    /^127\./.test(address) ||
    /^::ffff:127\./i.test(address)
  );
}

function singleHeader(headers: IncomingHttpHeaders, name: string) {
  const value = headers[name];
  return Array.isArray(value) ? undefined : value;
}

export function relayIdentity(address: string, secret: string) {
  if (!isIP(address) || !validSecret(secret))
    throw new Error("Identité du relais invalide.");
  return {
    [RELAY_CLIENT_ADDRESS_HEADER]: address,
    [RELAY_CLIENT_SIGNATURE_HEADER]: signature(address, secret),
  };
}

export function trustedRelayClientAddress(
  headers: IncomingHttpHeaders,
  peerAddress: string | undefined,
  secret: string,
) {
  const peer = peerAddress || "unknown";
  if (!loopback(peer) || !validSecret(secret)) return peer;
  const address = singleHeader(headers, RELAY_CLIENT_ADDRESS_HEADER) || "";
  const supplied =
    singleHeader(headers, RELAY_CLIENT_SIGNATURE_HEADER) || "";
  if (!isIP(address) || !signaturePattern.test(supplied)) return peer;
  const expected = signature(address, secret);
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))
    ? address
    : peer;
}

export function forwardRelayIdentity(source: Headers, destination: Headers) {
  const address = source.get(RELAY_CLIENT_ADDRESS_HEADER) || "";
  const supplied = source.get(RELAY_CLIENT_SIGNATURE_HEADER) || "";
  if (!isIP(address) || !signaturePattern.test(supplied)) return;
  destination.set(RELAY_CLIENT_ADDRESS_HEADER, address);
  destination.set(RELAY_CLIENT_SIGNATURE_HEADER, supplied);
}
