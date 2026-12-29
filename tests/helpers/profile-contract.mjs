import assert from "node:assert/strict";
import { managedKeysContract } from "./reader-access.mjs";

// Règles d'accès communes à tous les profils. Une protection ajoutée à un profil
// se vérifie ici pour que les autres la reçoivent aussi (voir AGENTS.md).
const readerRoutes = [
  "/api/overview",
  "/api/documents",
  "/api/document-catalog",
  "/api/home-documents",
  "/api/publications",
  "/api/publication-catalog",
  "/api/search-index",
  "/api/export",
];
const adminRoutes = [
  "/api/admin/status",
  "/api/admin/readers",
  "/api/admin/home-documents",
];
const adminWrites = [
  ["POST", "/api/admin/import", { documents: [] }],
  ["POST", "/api/admin/publish", {}],
  ["POST", "/api/admin/readers", { kind: "key", label: "Refusé" }],
  ["POST", "/api/admin/home-documents", { ids: [] }],
  ["POST", "/api/admin/search-index", {}],
];

/**
 * @param {(path: string, init?: RequestInit) => Promise<Response>} request
 * @param {{admin: string, reader: string}} keys
 */
export async function profileContract(request, { admin, reader }) {
  const send = (method, path, body, headers = {}) =>
    request(path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const status = async (expected, method, path, body, headers) => {
    const response = await send(method, path, body, headers);
    const label = `${method} ${path}`;
    assert.equal(response.status, expected, label);
    assert.match(response.headers.get("cache-control"), /no-store/, label);
    assert.equal(
      response.headers.get("x-content-type-options"),
      "nosniff",
      label,
    );
    await response.arrayBuffer();
  };
  const login = async (path, token) => {
    const response = await send("POST", path, { token });
    assert.equal(response.status, 200, path);
    const cookie = response.headers.get("set-cookie");
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);
    return { cookie: cookie.split(";")[0] };
  };

  await status(200, "GET", "/api/health");
  const readerSession = await login("/api/session", reader);
  const adminSession = await login("/api/admin/session", admin);

  for (const path of readerRoutes) {
    await status(401, "GET", path);
    await status(200, "GET", path, undefined, readerSession);
  }
  for (const path of adminRoutes) {
    await status(401, "GET", path);
    await status(401, "GET", path, undefined, readerSession);
    await status(200, "GET", path, undefined, adminSession);
  }
  for (const [method, path, body] of adminWrites) {
    await status(401, method, path, body);
    await status(401, method, path, body, readerSession);
    await status(403, method, path, body, {
      ...adminSession,
      origin: "https://attaquant.invalid",
    });
  }
  for (const [path, token] of [
    ["/api/session", reader],
    ["/api/admin/session", admin],
  ])
    await status(
      403,
      "POST",
      path,
      { token },
      {
        origin: "https://attaquant.invalid",
      },
    );
  await status(401, "POST", "/api/admin/session", { token: reader });

  await managedKeysContract(request, admin, reader);

  await status(200, "DELETE", "/api/session", undefined, readerSession);
  await status(401, "GET", "/api/documents", undefined, readerSession);
  await status(200, "GET", "/api/admin/status", undefined, adminSession);
}
