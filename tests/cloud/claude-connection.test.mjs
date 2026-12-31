import { connect } from "node:net";
import { text } from "node:stream/consumers";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCloud } from "../helpers/cloud.mjs";
import { sha } from "../../server/corpus.ts";

const folderId = "20000000000000000000000000000000";
const backend = "https://cahier-example.account-example.workers.dev";
const site = "https://app.example.test";
const client = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const redirect = "https://claude.ai/api/mcp/auth_callback";
const resource = `${backend}/api/mcp`;
const verifier = "v".repeat(64);

test("Claude connector: consent, direct uploads and coexistence with Library transfers", async (t) => {
  const libraryFile = (name, content) => ({
    libraryId: `libfile_${name}`,
    path: `Notes/${name}.md`,
    transportId: `file_${name}`,
    revision: "3",
    bytes: Buffer.byteLength(content),
    modifiedAt: "2026-10-24T15:00:00Z",
    mime: "text/markdown",
  });
  const originals = { alpha: "Alpha", beta: "Beta" };
  const manifest = {
    schema_version: 3,
    folder: { id: folderId, path: "/Corpus" },
    complete: true,
    files: Object.entries(originals).map(([name, text]) =>
      libraryFile(name, text),
    ),
  };
  const persistence = await mkdtemp(join(tmpdir(), "cahier-claude-"));
  const settings = {
    persistence,
    oauth: {
      PUBLIC_APP_ORIGIN: site,
      CAHIER_BACKEND_URL: backend,
      CAHIER_CORPUS_FOLDER_ID: folderId,
      OAUTH_ADMIN_EMAIL: "premier@example.test",
      GITHUB_CLIENT_ID: "fixture-github",
      GITHUB_CLIENT_SECRET: "fixture-secret",
    },
    outboundService: async (req) => {
      const url = new URL(req.url);
      // Mirrors the document published by Claude, including its extra grant.
      if (req.url === client)
        return Response.json({
          client_id: client,
          client_name: "Claude",
          client_uri: "https://claude.ai",
          redirect_uris: [redirect],
          grant_types: [
            "authorization_code",
            "refresh_token",
            "urn:ietf:params:oauth:grant-type:jwt-bearer",
          ],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        });
      if (url.pathname === "/manifest") return Response.json(manifest);
      return new Response(originals[url.pathname.slice(1)]);
    },
  };
  let { mf, admin, reader } = createCloud(settings);
  t.after(async () => {
    await mf.dispose();
    await rm(persistence, { recursive: true, force: true });
  });
  const request = (path, options = {}) =>
    mf.dispatchFetch(new URL(path, backend).href, {
      redirect: "manual",
      ...options,
    });
  const ns = await mf.getDurableObjectNamespace("ARCHIVE");
  const stub = ns.get(ns.idFromName("cahier-de-corpus"));
  const library = "https://files.example.test";
  const receiveLibrary = async () => {
    const begun = await stub.corpusOperation("begin", {
      url: `${library}/manifest`,
    });
    assert.ok(begun.run, begun.error);
    for (const file of begun.missing) {
      const name = file.libraryId.slice("libfile_".length);
      const result = await stub.corpusOperation("file", {
        runId: begun.run.id,
        libraryId: file.libraryId,
        url: `${library}/${name}`,
        metadataAfter: file,
        sha256: sha(originals[name]),
      });
      assert.equal(result.received, true, result.error);
    }
    return begun.run.id;
  };
  const commitLibrary = (runId) =>
    stub.corpusOperation("commit", { runId, url: `${library}/manifest` });
  const publish = async (runId) => {
    const receipt = await commitLibrary(runId);
    assert.ok(receipt.completedAt, receipt.error);
  };

  const login = await request("/api/admin/session", {
    method: "POST",
    headers: { "content-type": "application/json", origin: site },
    body: JSON.stringify({ token: admin }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];

  const authorize = (overrides = {}) =>
    request(
      "/api/connect/authorize?" +
        new URLSearchParams({
          client_id: client,
          redirect_uri: redirect,
          response_type: "code",
          resource,
          scope: "cahier.sync cahier.corpus offline_access",
          state: "opaque-test-state",
          code_challenge: createHash("sha256")
            .update(verifier)
            .digest("base64url"),
          code_challenge_method: "S256",
          ...overrides,
        }),
      { headers: { cookie } },
    );
  const exchange = (params) =>
    request("/api/connect/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: client, resource, ...params }),
    });
  let token, refresh;
  await t.test("consent is bound to the Claude callback", async () => {
    for (const redirect_uri of [
      "https://chatgpt.com/connector_platform/oauth/callback",
      "https://claude.ai/other",
    ])
      assert.equal((await authorize({ redirect_uri })).status, 400);
    assert.equal(
      (
        await authorize({
          client_id: "https://claude.ai.evil.example/client.json",
        })
      ).status,
      400,
    );
    const page = await authorize();
    const html = await page.text();
    assert.equal(page.status, 200, html);
    assert.match(html, /Autoriser Claude/);
    assert.match(html, /en mettre à jour ou en retirer/);
    assert.match(
      page.headers.get("content-security-policy"),
      /form-action 'self' https:\/\/chatgpt\.com https:\/\/claude\.ai;/,
    );
    const approved = await request("/api/connect/authorize", {
      method: "POST",
      headers: {
        cookie: `${cookie}; ${page.headers.get("set-cookie").split(";")[0]}`,
        origin: site,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        handle: html.match(/name="handle" value="([^"]+)"/)[1],
        decision: "approve",
      }),
    });
    assert.equal(approved.status, 302, await approved.text());
    const callback = new URL(approved.headers.get("location"));
    assert.equal(callback.origin + callback.pathname, redirect);
    const exchanged = await exchange({
      grant_type: "authorization_code",
      code: callback.searchParams.get("code"),
      redirect_uri: redirect,
      code_verifier: verifier,
    });
    const json = await exchanged.json();
    assert.equal(exchanged.status, 200, JSON.stringify(json));
    token = json.access_token;
    refresh = json.refresh_token;
  });

  const rpc = async (method, params, origin = "https://claude.ai") => {
    const response = await request("/api/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": "2025-03-26",
        origin,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (response.status !== 200) return { status: response.status };
    const json = await response.json();
    assert.equal(json.error, undefined, JSON.stringify(json.error));
    return json.result;
  };
  const call = async (name, args) => {
    const result = await rpc("tools/call", { name, arguments: args });
    return result.isError
      ? { error: result.content[0].text }
      : result.structuredContent;
  };
  const describe = (path, content) => ({
    path,
    bytes: Buffer.byteLength(content),
    sha256: sha(content),
  });
  const upload = (url, ticket, body, method = "PUT") =>
    request(url, {
      method,
      headers: ticket ? { authorization: `Bearer ${ticket}` } : {},
      ...(method === "PUT" ? { body } : {}),
    });

  // Without a Content-Length header, the Worker receives no body at all.
  const uploadNothing = async (url, ticket) => {
    const { hostname, port } = await mf.ready;
    const socket = connect(Number(port), hostname);
    socket.write(
      [
        `PUT ${new URL(url).pathname} HTTP/1.1`,
        `Host: ${hostname}`,
        `Authorization: Bearer ${ticket}`,
        "Connection: close",
        "\r\n",
      ].join("\r\n"),
    );
    const [head, body] = (await text(socket)).split("\r\n\r\n");
    return new Response(body, { status: Number(head.split(" ")[1]) });
  };

  await t.test(
    "oversized direct lots stop before tool validation",
    async () => {
      const begin = (args) => ({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "cahier_files_begin", arguments: args },
      });
      const zeros = (length) => Array.from({ length }, () => 0);
      const post = (body) =>
        request("/api/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
            "mcp-protocol-version": "2025-03-26",
            origin: "https://claude.ai",
          },
          body,
        });
      for (const message of [
        begin({ files: zeros(200_000) }),
        begin({ files: [], remove: zeros(501) }),
        // A batch cannot spread the same work over several calls.
        [begin({ files: zeros(300) }), begin({ files: zeros(300) })],
      ]) {
        // The transport ignores a leading byte order mark, so must the guard.
        for (const prefix of ["", "\ufeff"]) {
          const response = await post(prefix + JSON.stringify(message));
          assert.equal(response.status, 413);
          assert.match(
            (await response.json()).error.message,
            /cahier_files_inventory/,
          );
        }
      }
      assert.equal((await post(" ".repeat(2 * 1024 * 1024 + 1))).status, 413);
      for (const malformed of ["{", "null", "[null]"])
        assert.equal((await post(malformed)).status, 400);
    },
  );

  await t.test("Claude sees only tools it can use", async () => {
    assert.deepEqual(
      (await rpc("tools/list", {})).tools.map((tool) => tool.name),
      [
        "cahier_files_list",
        "cahier_files_begin",
        "cahier_files_inventory",
        "cahier_files_commit",
        "cahier_corpus_status",
        "get_profile",
      ],
    );
    assert.equal(
      (await rpc("tools/list", {}, "https://evil.example")).status,
      403,
    );
    assert.deepEqual(await call("cahier_files_list", {}), {
      total: 0,
      files: [],
    });
  });

  await publish(await receiveLibrary());
  const files = {
    "Notes/alpha.md": "Alpha revu par Claude",
    "Claude/nouveau.md": "Nouveau",
    "Claude/__init__.py": "",
  };
  const lot = Object.entries(files).map(([path, text]) => describe(path, text));
  let prepared;
  await t.test("uploads require a valid ticket and exact bytes", async () => {
    prepared = await call("cahier_files_begin", { files: lot });
    assert.equal(prepared.error, undefined);
    assert.equal(prepared.state, "staging");
    assert.deepEqual(prepared.counts, { total: 4, received: 1 });
    assert.deepEqual(
      prepared.missing.map((file) => file.path).sort(),
      Object.keys(files).sort(),
    );
    const { ticket, runId } = prepared;
    const { uploadUrl, path } = prepared.missing.find((file) => file.bytes);
    assert.ok(uploadUrl.startsWith(`${backend}/api/connect/upload/libfile_`));
    assert.equal((await upload(uploadUrl, null, files[path])).status, 401);
    assert.equal((await upload(uploadUrl, token, files[path])).status, 401);
    const [payload, signature] = ticket.split(".");
    const forged = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(payload, "base64url")),
        runId: "0".repeat(64),
      }),
    ).toString("base64url");
    assert.equal(
      (await upload(uploadUrl, `${forged}.${signature}`, files[path])).status,
      401,
    );
    assert.equal((await upload(uploadUrl, ticket, "", "GET")).status, 405);
    const corrupted = await upload(
      uploadUrl,
      ticket,
      "x".repeat(files[path].length),
    );
    assert.equal(corrupted.status, 422);
    assert.deepEqual(await corrupted.json(), {
      error: "FILE_INTEGRITY_CHECK_FAILED",
    });
    // A carried Library original cannot be replaced through a ticket.
    const carried = await upload(
      `${backend}/api/connect/upload/libfile_beta`,
      ticket,
      "Beta",
    );
    assert.deepEqual(await carried.json(), {
      error: "CORPUS_FILE_NOT_IN_MANIFEST",
    });
    assert.deepEqual(await call("cahier_files_commit", { runId }), {
      error: "CORPUS_INCOMPLETE",
    });
  });

  await t.test("a completed lot keeps every other file", async () => {
    for (const { uploadUrl, path } of prepared.missing) {
      const response = await (files[path]
        ? upload(uploadUrl, prepared.ticket, files[path])
        : uploadNothing(uploadUrl, prepared.ticket));
      assert.equal(response.status, 200, await response.text());
    }
    const { runId } = prepared;
    const receipt = await call("cahier_files_commit", { runId });
    assert.equal(receipt.error, undefined);
    assert.equal(receipt.files, 4);
    assert.equal(receipt.changed, 3);
    assert.equal(receipt.published, false);
    assert.equal((await call("cahier_files_commit", { runId })).replayed, true);
    const again = await call("cahier_files_begin", { files: lot });
    assert.equal(again.runId, runId);
    assert.deepEqual(again.missing, []);
    assert.equal(again.ticket, undefined);
    const closed = await upload(
      prepared.missing[0].uploadUrl,
      prepared.ticket,
      files[prepared.missing[0].path],
    );
    assert.deepEqual(await closed.json(), { error: "CORPUS_RUN_CLOSED" });
  });

  await t.test("Library transfers still work after a Claude lot", async () => {
    originals.beta = "Beta deux";
    manifest.files[1] = {
      ...libraryFile("beta", originals.beta),
      revision: "4",
    };
    const runId = await receiveLibrary();
    // Claude cannot validate a Library run without its second inventory.
    assert.deepEqual(await call("cahier_files_commit", { runId }), {
      error: "CORPUS_UPLOAD_RUN_REQUIRED",
    });
    const receipt = await commitLibrary(runId);
    assert.equal(receipt.files, 2, receipt.error);
  });

  await t.test("a complete inventory replaces the corpus", async () => {
    const all = Object.fromEntries(
      Array.from({ length: 501 }, (_, i) => [`Dossier/${i}.txt`, `n° ${i}`]),
    );
    const body = JSON.stringify({
      files: Object.entries(all).map(([path, text]) => describe(path, text)),
      complete: true,
    });
    const { uploadUrl, ticket } = await call("cahier_files_inventory", {});
    // A lot ticket cannot submit another inventory, nor the reverse.
    assert.equal((await upload(uploadUrl, prepared.ticket, body)).status, 400);
    assert.equal(
      (await upload(prepared.missing[0].uploadUrl, ticket, "x")).status,
      422,
    );
    assert.equal((await upload(uploadUrl, ticket, "{}")).status, 400);
    const response = await upload(uploadUrl, ticket, body);
    const lot = await response.json();
    assert.equal(response.status, 200, JSON.stringify(lot));
    assert.equal(lot.missing.length, 501);
    assert.equal(lot.removedCount, 2);
    for (let i = 0; i < lot.missing.length; i += 25)
      await Promise.all(
        lot.missing.slice(i, i + 25).map(async (file) => {
          const sent = await upload(file.uploadUrl, lot.ticket, all[file.path]);
          assert.equal(sent.status, 200, await sent.text());
        }),
      );
    const { runId } = lot;
    assert.deepEqual(await call("cahier_files_commit", { runId }), {
      error: "CORPUS_REMOVALS_NOT_CONFIRMED",
    });
    const receipt = await call("cahier_files_commit", { runId, removed: 2 });
    assert.equal(receipt.files, 501, receipt.error);
    const list = await call("cahier_files_list", { offset: 500 });
    assert.equal(list.total, 501);
    assert.equal(list.files.length, 1);
  });

  await t.test(
    "five hundred long paths retain the larger body allowance",
    async () => {
      const files = Array.from({ length: 500 }, (_, i) => {
        const content = String(i);
        return describe(`${i}-${"x".repeat(1_200)}.txt`, content);
      });
      assert.ok(JSON.stringify({ files }).length > 256 * 1024);
      const result = await call("cahier_files_begin", { files });
      assert.equal(result.error, undefined);
      assert.ok(result.runId);
    },
  );

  await t.test(
    "changing the administrator account ends the connections it granted",
    async () => {
      const content = "Gamma";
      const { missing, ticket } = await call("cahier_files_begin", {
        files: [describe("gamma.txt", content)],
      });
      const send = () => upload(missing[0].uploadUrl, ticket, content);
      const restart = async (oauth) => {
        await mf.dispose();
        mf = createCloud({
          ...settings,
          admin,
          reader,
          oauth: { ...settings.oauth, ...oauth },
        }).mf;
      };

      await restart({});
      assert.ok((await rpc("tools/list", {})).tools);
      assert.equal((await send()).status, 200);

      await restart({ OAUTH_ADMIN_EMAIL: "second@example.test" });
      assert.equal((await rpc("tools/list", {})).status, 401);
      assert.equal((await send()).status, 401);
      // A renewed token keeps the former grant, so it stays refused as well.
      const renewed = await exchange({
        grant_type: "refresh_token",
        refresh_token: refresh,
      });
      const json = await renewed.json();
      assert.equal(renewed.status, 200, JSON.stringify(json));
      token = json.access_token;
      assert.equal((await rpc("tools/list", {})).status, 401);
      assert.equal(
        (await request("/api/admin/status", { headers: { cookie } })).status,
        401,
      );
    },
  );
});
