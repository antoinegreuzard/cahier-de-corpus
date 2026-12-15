import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCloud } from "../helpers/cloud.mjs";
import { chromium, expect } from "@playwright/test";
import { fixture, SCOPE } from "../helpers/library-bundle.mjs";

const folderId = "20000000000000000000000000000000";
const BACKEND_URL = "https://cahier-example.account-example.workers.dev";
const site = "https://app.example.test",
  client = "https://chatgpt.com/oauth/client.json",
  redirect = "https://chatgpt.com/connector_platform/oauth/callback",
  resource = `${BACKEND_URL}/api/mcp`;
const oauth = {
  PUBLIC_APP_ORIGIN: site,
  CAHIER_BACKEND_URL: BACKEND_URL,
  CAHIER_CORPUS_FOLDER_ID: folderId,
  CAHIER_LIBRARY_SCOPE: JSON.stringify(SCOPE),
  CAHIER_PREVIOUS_NAMESPACE: "ancien",
};
const verifier = "v".repeat(64),
  challenge = createHash("sha256").update(verifier).digest("base64url");
test("Work connector: OAuth consent, PKCE, MCP file transfer, restart, refresh and revocation", async (t) => {
  const persistence = await mkdtemp(join(tmpdir(), "cahier-mcp-"));
  const f = fixture();
  f.manifest.folder.id = folderId;
  const zip = f.zip();
  const outboundService = async (req) => {
    if (req.url === client)
      return Response.json({
        client_id: client,
        client_name: "ChatGPT",
        client_uri: "https://chatgpt.com",
        redirect_uris: [redirect],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      });
    if (req.url === "https://files.example.test/export.zip") {
      assert.equal(req.headers.get("authorization"), null);
      assert.equal(req.headers.get("cookie"), null);
      return new Response(zip);
    }
    throw new Error("Unexpected outbound request");
  };
  let { mf, admin, reader } = createCloud({
    persistence,
    outboundService,
    oauth,
  });
  t.after(async () => {
    await mf.dispose();
    await rm(persistence, { recursive: true, force: true });
  });
  const request = (path, options = {}) =>
    mf.dispatchFetch(BACKEND_URL + path, { redirect: "manual", ...options });
  const post = (path, body, headers = {}) =>
    request(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const tokenPost = (params) =>
    request("/api/connect/token", {
      method: "POST",
      body: new URLSearchParams(params),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
  const startPath =
    "/api/connect/authorize?" +
    new URLSearchParams({
      client_id: client,
      redirect_uri: redirect,
      response_type: "code",
      resource,
      scope: "ancien.sync offline_access",
      state: "opaque-test-state",
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
  const start = (cookie) =>
    request(startPath, { headers: cookie ? { cookie } : {} });
  const submit = (handle, cookie, decision = "approve", origin = site) =>
    request("/api/connect/authorize", {
      method: "POST",
      headers: {
        cookie,
        origin,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ handle, decision }),
    });
  let cookie, token, refresh, preview, exchanged;
  await t.test(
    "discovery challenges and administrator-only consent",
    async () => {
      const unauthorized = await request("/api/mcp");
      assert.equal(unauthorized.status, 401);
      assert.match(
        unauthorized.headers.get("www-authenticate"),
        /oauth-protected-resource/,
      );
      assert.equal(
        (
          await request("/api/mcp", {
            headers: { authorization: `Bearer ${admin}` },
          })
        ).status,
        401,
      );
      const metadata = await (
        await request("/.well-known/oauth-authorization-server")
      ).json();
      assert.equal(metadata.issuer, BACKEND_URL);
      assert.equal(
        metadata.authorization_endpoint,
        site + "/api/connect/authorize",
      );
      assert.equal(metadata.client_id_metadata_document_supported, true);
      const protectedMetadata = await (
        await request("/.well-known/oauth-protected-resource/api/mcp")
      ).json();
      assert.equal(protectedMetadata.resource, resource);
      assert.match(await (await start()).text(), /Reprendre la connexion/);
      const readerLogin = await post(
        "/api/session",
        { token: reader },
        { origin: site },
      );
      const readerCookie = readerLogin.headers.get("set-cookie").split(";")[0];
      assert.match(
        await (await start(readerCookie)).text(),
        /Reprendre la connexion/,
      );
      assert.equal((await submit("fake", readerCookie)).status, 401);
      const adminLogin = await post(
        "/api/admin/session",
        { token: admin },
        { origin: site },
      );
      assert.equal(adminLogin.status, 200);
      cookie = adminLogin.headers.get("set-cookie").split(";")[0];
      assert.equal(
        (
          await request(
            startPath.replace(
              encodeURIComponent(client),
              encodeURIComponent("https://evil.example/client.json"),
            ),
            { headers: { cookie } },
          )
        ).status,
        400,
      );
    },
  );
  await t.test(
    "browser-bound one-time consent rejects CSRF and can be denied",
    async () => {
      const page = await start(cookie),
        html = await page.text();
      assert.equal(page.status, 200, html);
      assert.match(html, /Autoriser ChatGPT/);
      assert.match(html, /Transfert des documents configurés/);
      assert.doesNotMatch(html, /cahier\.sync/);
      assert.match(
        page.headers.get("content-security-policy"),
        /frame-ancestors 'none'/,
      );
      const handle = html.match(/name="handle" value="([^"]+)"/)[1];
      const consentCookie = page.headers.get("set-cookie").split(";")[0];
      assert.equal(
        (await submit(handle, cookie, "approve", "https://evil.example"))
          .status,
        403,
      );
      assert.equal((await submit(handle, cookie)).status, 400);
      const denied = await submit(
        handle,
        cookie + "; " + consentCookie,
        "deny",
      );
      assert.equal(denied.status, 302);
      assert.equal(
        new URL(denied.headers.get("location")).searchParams.get("error"),
        "access_denied",
      );
      assert.equal(
        (await submit(handle, cookie + "; " + consentCookie)).status,
        400,
      );
    },
  );
  await t.test(
    "browser resumes a Strict session after cross-site navigation and submits the bound consent",
    async () => {
      const browser = await chromium.launch({
        ...(process.env.CHROMIUM_PATH
          ? { executablePath: process.env.CHROMIUM_PATH }
          : {}),
      });
      try {
        const context = await browser.newContext();
        await context.addCookies([
          {
            name: "cahier_session",
            value: cookie.slice("cahier_session=".length),
            domain: new URL(site).hostname,
            path: "/",
            secure: true,
            httpOnly: true,
            sameSite: "Strict",
          },
        ]);
        await context.route("**/*", async (route) => {
          const req = route.request(),
            url = new URL(req.url());
          if (url.origin === "https://chatgpt.com")
            return route.fulfill({
              contentType: "text/html",
              body:
                url.pathname === "/test"
                  ? `<a href="${site}${startPath.replaceAll("&", "&amp;")}">Connecter</a>`
                  : "Retour Work",
            });
          assert.equal(url.origin, site);
          const response = await request(url.pathname + url.search, {
            method: req.method(),
            headers: await req.allHeaders(),
            ...(req.postDataBuffer() ? { body: req.postDataBuffer() } : {}),
          });
          await route.fulfill({
            status: response.status,
            headers: Object.fromEntries(response.headers),
            body: Buffer.from(await response.arrayBuffer()),
          });
        });
        const page = await context.newPage();
        await page.goto("https://chatgpt.com/test");
        await page
          .getByRole("link", { name: "Connecter", exact: true })
          .click();
        await expect(
          page.getByRole("link", { name: "Reprendre la connexion" }),
        ).toBeVisible();
        await page
          .getByRole("link", { name: "Reprendre la connexion" })
          .click();
        await expect(
          page.getByRole("heading", { name: "Autoriser ChatGPT ?" }),
        ).toBeVisible();
        await page.getByRole("button", { name: "Refuser" }).click();
        await expect(page).toHaveURL(
          /chatgpt.com\/connector_platform\/oauth\/callback\?.*error=access_denied/,
        );
      } finally {
        await browser.close();
      }
    },
  );
  await t.test(
    "authorization code is PKCE-bound and exchanged once",
    async () => {
      const page = await start(cookie),
        html = await page.text();
      const handle = html.match(/name="handle" value="([^"]+)"/)[1];
      const consentCookie = page.headers.get("set-cookie").split(";")[0];
      const result = await submit(handle, cookie + "; " + consentCookie);
      assert.equal(result.status, 302, await result.text());
      const callback = new URL(result.headers.get("location"));
      assert.equal(callback.searchParams.get("state"), "opaque-test-state");
      assert.equal(callback.searchParams.get("iss"), BACKEND_URL);
      const params = {
        grant_type: "authorization_code",
        client_id: client,
        code: callback.searchParams.get("code"),
        redirect_uri: redirect,
        code_verifier: verifier,
        resource,
      };
      assert.equal(
        (await tokenPost({ ...params, code_verifier: "wrong".repeat(12) }))
          .status,
        400,
      );
      const response = await tokenPost(params),
        json = await response.json();
      assert.equal(response.status, 200, JSON.stringify(json));
      token = json.access_token;
      refresh = json.refresh_token;
      assert.ok(token && refresh);
      exchanged = params;
    },
  );
  const rpc = async (method, params, bearer = token) => {
    const response = await post(
      "/api/mcp",
      { jsonrpc: "2.0", id: 1, method, params },
      {
        authorization: `Bearer ${bearer}`,
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-03-26",
      },
    );
    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.error, undefined, JSON.stringify(json.error));
    return json.result;
  };
  const file = {
    download_url: "https://files.example.test/export.zip",
    file_id: "file_transport_zip",
    file_name: "export.zip",
    mime_type: "application/zip",
  };
  await t.test(
    "MCP exposes a file-aware restricted tool set; missing initial corpus is never recreated",
    async () => {
      const initialize = await rpc("initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "test-work", version: "1" },
      });
      assert.equal(initialize.serverInfo.name, "cahier-de-corpus");
      assert.equal(initialize.serverInfo.title, "Cahier de corpus");
      const list = await rpc("tools/list", {});
      assert.deepEqual(
        list.tools
          .map((x) => x.name)
          .filter((name) => !name.startsWith("ancien_")),
        [
          "cahier_corpus_begin",
          "cahier_corpus_status",
          "cahier_corpus_file",
          "cahier_corpus_commit",
          "cahier_corpus_pack",
          "get_profile",
          "cahier_sync_status",
          "cahier_preview_library",
          "cahier_import_library",
        ],
      );
      assert.ok(list.tools.some((x) => x.name === "ancien_sync_status"));
      assert.match(
        list.tools.find((x) => x.name === "cahier_corpus_begin").description,
        /folder\.path avec le chemin exact du dossier racine/,
      );
      assert.deepEqual(
        list.tools.find((x) => x.name === "cahier_preview_library")._meta[
          "openai/fileParams"
        ],
        ["archive"],
      );
      const restricted = await rpc("tools/call", {
        name: "cahier_corpus_status",
        arguments: {},
      });
      assert.equal(restricted.isError, true);
      assert.equal(restricted.content[0].text, "CORPUS_SCOPE_REQUIRED");
      const profile = await rpc("tools/call", {
        name: "get_profile",
        arguments: {},
      });
      assert.ok(profile.structuredContent.id);
      const empty = await rpc("tools/call", {
        name: "ancien_sync_status",
        arguments: {},
      });
      assert.equal(empty.isError, true);
      assert.match(empty.content[0].text, /EXISTING_LIBRARY_DOCUMENT_REQUIRED/);
      const imported = await post(
        "/api/admin/import",
        { documents: fixture("1").records },
        { authorization: `Bearer ${admin}` },
      );
      assert.equal(imported.status, 200);
      await post(
        "/api/admin/publish",
        {},
        { authorization: `Bearer ${admin}` },
      );
      const invalid = await rpc("tools/call", {
        name: "cahier_preview_library",
        arguments: { archive: { ...file, download_url: "http://127.0.0.1" } },
      });
      assert.equal(invalid.isError, true);
      assert.equal(invalid.content[0].text, "INVALID_FILE_URL");
    },
  );
  await t.test(
    "preview imports nothing; apply stores new originals without publishing",
    async () => {
      const result = await rpc("tools/call", {
        name: "cahier_preview_library",
        arguments: { archive: file },
      });
      assert.equal(result.isError, undefined, JSON.stringify(result));
      preview = result.structuredContent;
      assert.equal(preview.changes, 3);
      const status = await rpc("tools/call", {
        name: "cahier_sync_status",
        arguments: {},
      });
      assert.equal(status.structuredContent.lastTransfer, null);
      const receipt = await rpc("tools/call", {
        name: "cahier_import_library",
        arguments: { archive: file, proposalId: preview.proposalId },
      });
      assert.equal(receipt.isError, undefined, JSON.stringify(receipt));
      assert.equal(receipt.structuredContent.updated, 3);
      assert.equal(receipt.structuredContent.published, false);
    },
  );
  await t.test(
    "tokens, source registry and receipts survive a complete runtime restart",
    async () => {
      await mf.dispose();
      mf = createCloud({
        persistence,
        admin,
        reader,
        outboundService,
        oauth,
      }).mf;
      const receipt = await rpc("tools/call", {
        name: "cahier_import_library",
        arguments: { archive: file, proposalId: preview.proposalId },
      });
      assert.equal(receipt.structuredContent.replayed, true);
      assert.equal(receipt.structuredContent.notify, false);
      const status = await rpc("tools/call", {
        name: "cahier_sync_status",
        arguments: {},
      });
      assert.deepEqual(
        status.structuredContent.files.map((x) => x.siteVersion),
        [2, 2, 1, 2],
      );
      assert.equal(
        status.structuredContent.files.filter((x) => x.pending).length,
        3,
      );
      assert.equal(
        (
          await request("/api/mcp", {
            headers: {
              authorization: `Bearer ${token}`,
              origin: "https://evil.example",
            },
          })
        ).status,
        403,
      );
    },
  );
  await t.test(
    "refresh remains resource-bound and revocation removes access",
    async () => {
      assert.equal(
        (
          await tokenPost({
            grant_type: "refresh_token",
            client_id: client,
            refresh_token: refresh,
            resource: "https://evil.example/mcp",
          })
        ).status,
        400,
      );
      const renewed = await tokenPost({
        grant_type: "refresh_token",
        client_id: client,
        refresh_token: refresh,
        resource,
      });
      const json = await renewed.json();
      assert.equal(renewed.status, 200, JSON.stringify(json));
      token = json.access_token;
      refresh = json.refresh_token;
      await rpc("tools/list", {});
      const revoked = await tokenPost({
        client_id: client,
        token: refresh,
        token_type_hint: "refresh_token",
      });
      assert.equal(revoked.status, 200);
      assert.equal(
        (
          await request("/api/mcp", {
            headers: { authorization: `Bearer ${token}` },
          })
        ).status,
        401,
      );
      assert.equal((await tokenPost(exchanged)).status, 400);
    },
  );
  await t.test(
    "expanded corpus requires an explicit new consent and grants the new scope",
    async () => {
      const url = new URL(startPath, site);
      url.searchParams.set("scope", "cahier.sync cahier.corpus offline_access");
      const response = await request(url.pathname + url.search, {
        headers: { cookie },
      });
      const html = await response.text();
      assert.match(html, /tous ses sous-dossiers/);
      const handle = html.match(/name="handle" value="([^"]+)"/)[1];
      const consentCookie = response.headers.get("set-cookie").split(";")[0];
      const approved = await submit(handle, cookie + "; " + consentCookie);
      const callback = new URL(approved.headers.get("location"));
      const result = await tokenPost({
        grant_type: "authorization_code",
        client_id: client,
        code: callback.searchParams.get("code"),
        redirect_uri: redirect,
        code_verifier: verifier,
        resource,
      });
      assert.equal(result.status, 200);
      const scoped = await result.json();
      assert.ok(scoped.scope.split(" ").includes("cahier.corpus"));
      const status = await rpc(
        "tools/call",
        { name: "cahier_corpus_status", arguments: {} },
        scoped.access_token,
      );
      assert.equal(status.isError, undefined);
      assert.equal(status.structuredContent.run, null);
      const discovery = await (
        await request("/.well-known/oauth-protected-resource/api/mcp")
      ).json();
      assert.ok(discovery.scopes_supported.includes("cahier.corpus"));
    },
  );
});
