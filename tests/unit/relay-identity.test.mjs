import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import {
  RELAY_CLIENT_ADDRESS_HEADER,
  RELAY_CLIENT_SIGNATURE_HEADER,
  forwardRelayIdentity,
  relayIdentity,
  trustedRelayClientAddress,
} from "../../shared/relay-identity.ts";
import {
  localRelayTarget,
  relayClientAddress,
} from "../../scripts/local-relay.ts";

const secret = randomBytes(32).toString("hex");

test("relay identities require a loopback peer and an authentic signature", () => {
  const address = "192.0.2.10";
  const identity = relayIdentity(address, secret);
  assert.equal(
    trustedRelayClientAddress(identity, "127.0.0.1", secret),
    address,
  );
  assert.equal(
    trustedRelayClientAddress(
      { ...identity, [RELAY_CLIENT_ADDRESS_HEADER]: "192.0.2.11" },
      "127.0.0.1",
      secret,
    ),
    "127.0.0.1",
  );
  assert.equal(
    trustedRelayClientAddress(identity, "198.51.100.20", secret),
    "198.51.100.20",
  );
  assert.equal(
    trustedRelayClientAddress(identity, "127.0.0.1", "invalid"),
    "127.0.0.1",
  );
});

test("key relay copies only a well-formed opaque identity pair", () => {
  const identity = relayIdentity("2001:db8::10", secret);
  const destination = new Headers();
  forwardRelayIdentity(new Headers(identity), destination);
  assert.equal(destination.get(RELAY_CLIENT_ADDRESS_HEADER), "2001:db8::10");
  assert.equal(
    destination.get(RELAY_CLIENT_SIGNATURE_HEADER),
    identity[RELAY_CLIENT_SIGNATURE_HEADER],
  );
  const malformed = new Headers({
    [RELAY_CLIENT_ADDRESS_HEADER]: "forged",
    [RELAY_CLIENT_SIGNATURE_HEADER]: "0".repeat(64),
  });
  const rejected = new Headers();
  forwardRelayIdentity(malformed, rejected);
  assert.equal(rejected.has(RELAY_CLIENT_ADDRESS_HEADER), false);
  assert.equal(rejected.has(RELAY_CLIENT_SIGNATURE_HEADER), false);
});

test("local relay selects a trusted client address and bypasses Next only for backend routes", () => {
  const forwarded = { "x-forwarded-for": "203.0.113.1, 192.0.2.40" };
  assert.equal(relayClientAddress(forwarded, "172.18.0.1", true), "192.0.2.40");
  assert.equal(
    relayClientAddress(forwarded, "172.18.0.1", false),
    "172.18.0.1",
  );
  assert.equal(
    relayClientAddress(forwarded, "198.51.100.2", true),
    "198.51.100.2",
  );
  assert.equal(
    relayClientAddress({ "x-forwarded-for": "forged" }, "127.0.0.1", true),
    "127.0.0.1",
  );
  for (const path of ["/api", "/api/session?next=1", "/feed.xml"])
    assert.equal(localRelayTarget(path), "backend");
  for (const path of ["/", "/auth/key", "/apiary", "/_next/static/app.js"])
    assert.equal(localRelayTarget(path), "frontend");
});
