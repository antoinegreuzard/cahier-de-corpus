import assert from "node:assert/strict";

export async function managedKeysContract(request, admin, legacyReader) {
  const send = (path, method = "GET", body, headers = {}) =>
    request(path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const authorized = { authorization: `Bearer ${admin}` };
  const login = async (token) => {
    const result = await send("/api/session", "POST", { token });
    assert.equal(result.status, 200);
    return result.headers.get("set-cookie").split(";")[0];
  };
  const legacy = await login(legacyReader);
  for (const headers of [{}, { cookie: legacy }]) {
    assert.equal(
      (await send("/api/admin/readers", "GET", undefined, headers)).status,
      401,
    );
    assert.equal(
      (
        await send(
          "/api/admin/readers",
          "POST",
          { kind: "key", label: "Forbidden" },
          headers,
        )
      ).status,
      401,
    );
    assert.equal(
      (await send("/api/admin/readers/missing", "DELETE", undefined, headers))
        .status,
      401,
    );
    const page = await (
      await send(
        "/api/page-data?view=administration",
        "GET",
        undefined,
        headers,
      )
    ).json();
    assert.equal(page.seeds["/api/admin/readers"], undefined);
  }
  assert.equal(
    (
      await send(
        "/api/admin/readers",
        "POST",
        { kind: "key", label: "CSRF" },
        { ...authorized, Origin: "https://attacker.invalid" },
      )
    ).status,
    403,
  );
  const first = await send(
    "/api/admin/readers",
    "POST",
    { kind: "key", label: "Camille" },
    authorized,
  );
  assert.equal(first.status, 201);
  assert.match(first.headers.get("cache-control"), /private.*no-store/);
  const issued = await first.json();
  assert.match(issued.key, /^cahier_read_[A-Za-z0-9_-]{43}$/);
  const another = await (
    await send(
      "/api/admin/readers",
      "POST",
      { kind: "key", label: "Morgan" },
      authorized,
    )
  ).json();
  assert.notEqual(issued.key, another.key);
  const list = await (
    await send("/api/admin/readers", "GET", undefined, authorized)
  ).text();
  assert.ok(list.includes("Camille"));
  for (const forbidden of [issued.key, another.key, "key_hash", "subject"])
    assert.ok(!list.includes(forbidden));
  const cookie = await login(issued.key);
  const otherCookie = await login(another.key);
  assert.equal(
    (await (await send("/api/access", "GET", undefined, { cookie })).json())
      .role,
    "reader",
  );
  assert.equal(
    (await send("/api/overview", "GET", undefined, { cookie })).status,
    200,
  );
  assert.equal(
    (await send("/api/admin/session", "POST", { token: issued.key })).status,
    401,
  );
  for (const path of [
    "/api/admin/import",
    "/api/admin/publish",
    "/api/admin/search-index",
    "/api/admin/readers",
  ])
    assert.equal((await send(path, "POST", {}, { cookie })).status, 401);
  const page = await (
    await send(
      "/api/page-data?view=administration",
      "GET",
      undefined,
      authorized,
    )
  ).text();
  assert.ok(page.includes("Camille"));
  assert.ok(!page.includes(issued.key));
  const exported = await (
    await send("/api/export", "GET", undefined, authorized)
  ).text();
  assert.ok(!exported.includes(issued.key));
  assert.ok(!exported.includes("Camille"));
  const revoke = () =>
    send(
      `/api/admin/readers/${issued.grant.id}`,
      "DELETE",
      undefined,
      authorized,
    );
  assert.equal((await revoke()).status, 200);
  assert.equal((await revoke()).status, 200);
  assert.equal(
    (await (await send("/api/access", "GET", undefined, { cookie })).json())
      .allowed,
    false,
  );
  assert.equal(
    (await send("/api/overview", "GET", undefined, { cookie })).status,
    401,
  );
  assert.equal(
    (await send("/api/session", "POST", { token: issued.key })).status,
    401,
  );
  for (const unchanged of [legacy, otherCookie])
    assert.equal(
      (await send("/api/overview", "GET", undefined, { cookie: unchanged }))
        .status,
      200,
    );
  assert.equal(
    (await send("/api/admin/readers", "GET", undefined, authorized)).status,
    200,
  );
  return { issued, another, cookie, otherCookie };
}
