import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { previewOrigin } from "../shared/preview.ts";
import { targets } from "./preview-deploy.ts";
import { backendOrigin } from "../shared/backend.ts";
export async function verifyPreview(
  origin: string,
  backend: string,
  keys: { admin: string; reader: string },
  bypass: string,
  request: typeof fetch = fetch,
  botIdEnabled = false,
) {
  previewOrigin(origin, targets.teamSlug, targets.previewProjectSlug);
  backendOrigin(backend, false, "preview", targets.workersSubdomain);
  const get = (path: string, cookie = "", options: RequestInit = {}) => {
    const url = new URL(path, origin);
    assert.equal(url.origin, origin);
    return request(url, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        "x-vercel-protection-bypass": bypass,
        ...(cookie ? { cookie } : {}),
        ...options.headers,
      },
    });
  };
  const anon = await get("/documents");
  assert.equal(anon.status, 200);
  const html = await anon.text();
  assert.ok(html.includes("Préproduction"));
  assert.ok(!html.includes("Carnet de démonstration"));
  const access = await (await get("/api/access")).json();
  assert.equal(access.allowed, false);
  assert.deepEqual(access.providers, []);
  assert.equal((await get("/api/export")).status, 401);
  const sessions: string[] = [];
  try {
    for (const role of ["reader", "admin"] as const) {
      const login = await get(
        botIdEnabled
          ? role === "admin"
            ? "/auth/admin-key"
            : "/auth/key"
          : "/api/session",
        "",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: origin },
          body: JSON.stringify({ token: keys[role] }),
        },
      );
      assert.equal(login.status, 200);
      const cookie = login.headers.get("set-cookie")!.split(";")[0];
      sessions.push(cookie);
      assert.match(login.headers.get("set-cookie")!, /SameSite=Strict/i);
      assert.equal(
        (await (await get("/api/access", cookie)).json()).role,
        role,
      );
      const page = await get("/documents", cookie);
      assert.equal(page.status, 200);
      assert.match(page.headers.get("cache-control") || "", /no-store/);
      assert.ok((await page.text()).includes("Bienvenue"));
      assert.equal(
        (await get("/api/admin/status", cookie)).status,
        role === "admin" ? 200 : 401,
      );
      if (botIdEnabled) {
        const path = role === "admin" ? "/api/admin/session" : "/api/session";
        for (const endpoint of [
          new URL(path, origin),
          new URL(path, backend),
        ]) {
          const directLogin = await request(endpoint, {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.timeout(30000),
            headers: {
              "Content-Type": "application/json",
              Origin: origin,
              ...(endpoint.origin === origin
                ? { "x-vercel-protection-bypass": bypass }
                : {}),
            },
            body: JSON.stringify({ token: keys[role] }),
          });
          assert.equal(
            directLogin.status,
            403,
            "La Preview doit exiger la preuve BotID.",
          );
          assert.equal(directLogin.headers.has("set-cookie"), false);
        }
      }
    }
    const file = await get(
      "/api/corpus/file?path=Sources%2Fexemple.pdf&mode=download",
      sessions[0],
    );
    assert.equal(file.status, 200);
    const bytes = new Uint8Array(await file.arrayBuffer());
    assert.ok(bytes.length > 4.5 * 1024 * 1024);
    assert.equal(new TextDecoder().decode(bytes.slice(0, 8)), "%PDF-1.4");
    const direct = await request(
      backend + "/api/corpus/file?path=Sources%2Fexemple.pdf&mode=download",
      {
        headers: { Authorization: `Bearer ${keys.admin}` },
        redirect: "error",
        signal: AbortSignal.timeout(30000),
      },
    );
    assert.equal(direct.status, 200);
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      createHash("sha256")
        .update(new Uint8Array(await direct.arrayBuffer()))
        .digest("hex"),
    );
    const blocked = await get("/api/admin/import", sessions[1], {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://example.invalid",
      },
      body: "{}",
    });
    assert.equal(blocked.status, 403);
  } finally {
    for (const cookie of sessions)
      await get("/api/session", cookie, {
        method: "DELETE",
        headers: { Origin: origin },
      });
  }
}
