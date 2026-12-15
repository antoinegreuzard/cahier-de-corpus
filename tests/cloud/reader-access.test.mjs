import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCloud } from "../helpers/cloud.mjs";
import { managedKeysContract } from "../helpers/reader-access.mjs";

test("Cloudflare isolates and revokes reader keys; grants and sessions persist after Worker reconstruction", async (t) => {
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
  await cloud.mf.dispose();
  cloud = createCloud({ persistence, admin, reader });
  assert.equal(
    (await (await request("/api/access", { headers: { cookie } })).json())
      .allowed,
    false,
  );
  assert.equal(
    (
      await (
        await request("/api/access", { headers: { cookie: otherCookie } })
      ).json()
    ).role,
    "reader",
  );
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
  assert.equal(
    (
      await (
        await request("/api/access", { headers: { cookie: otherCookie } })
      ).json()
    ).allowed,
    false,
  );
});
