import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCloud, inspectArchive } from "../helpers/cloud.mjs";
import { managedKeysContract } from "../helpers/reader-access.mjs";

test("Cloudflare upgrades legacy sessions without reviving revoked reader access", async (t) => {
  const persistence = await mkdtemp(join(tmpdir(), "cahier-reader-access-"));
  let cloud = createCloud({ persistence });
  const { admin, reader } = cloud;
  t.after(async () => {
    await cloud.mf.dispose();
    await rm(persistence, { recursive: true, force: true });
  });
  const request = (path, init) =>
    cloud.mf.dispatchFetch("http://localhost" + path, init);
  const { cookie, otherCookie, another } = await managedKeysContract(
    request,
    admin,
    reader,
  );
  const login = await request("/api/admin/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: admin }),
  });
  assert.equal(login.status, 200);
  const adminCookie = login.headers.get("set-cookie").split(";")[0];
  const epoch = createHash("sha256").update(`${admin}:${reader}`).digest("hex");
  const storage = await inspectArchive(cloud.mf);
  await storage.exec("UPDATE sessions SET epoch=?", epoch);
  await storage.exec("UPDATE reader_sessions SET epoch=?", epoch);
  await cloud.mf.dispose();
  cloud = createCloud({
    persistence,
    admin,
    reader,
    oauth: { CAHIER_PREVIOUS_NAMESPACE: "ancien" },
  });
  const legacyAccess = async (sessionCookie) =>
    (
      await request("/api/access", {
        headers: { cookie: sessionCookie.replace(/^[^=]+/, "ancien_session") },
      })
    ).json();
  assert.equal((await legacyAccess(adminCookie)).role, "admin");
  assert.equal((await legacyAccess(otherCookie)).role, "reader");
  assert.equal((await legacyAccess(cookie)).allowed, false);
  const list = await (
    await request("/api/admin/readers", {
      headers: { authorization: `Bearer ${admin}` },
    })
  ).json();
  assert.equal(list.grants.length, 2);
  await request(`/api/admin/readers/${another.grant.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${admin}` },
  });
  assert.equal((await legacyAccess(otherCookie)).allowed, false);
});
