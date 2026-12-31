import assert from "node:assert/strict";
import { denseHtml } from "./dense-html.mjs";
import { zipEntries } from "./library-bundle.mjs";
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

// Fichiers que chaque test publie dans son profil avant d'appeler le contrat.
const utf16 = (text) => Buffer.from(`\ufeff${text}`, "utf16le");
// macOS décompose les accents des noms (NFD) ; un lien saisi les compose (NFC).
const forms = ["NFC", "NFD"];
const nfd = (name) => name.normalize("NFD");
const accentFolder = nfd("Études/");
const images = ["été.png", "île.png"];
// Les mêmes images dans le ZIP, chacune sous une seule forme.
const pieces = ["été.png", nfd("île.png")];
const gallery = images
  .flatMap((name) => forms.map((form) => name.normalize(form)))
  .map((name) => `<img src="${name}">`)
  .join("");
export const contractFiles = [
  ["dense.html", denseHtml],
  ["utf16.txt", utf16("Comparaison singulière\fpage suivante")],
  [`${accentFolder}relevé.html`, gallery],
  [`${accentFolder}été.png`, "image composée"],
  [`${accentFolder}${nfd("île.png")}`, "image décomposée"],
  [
    `${accentFolder}pièces.zip`,
    zipEntries(
      [
        [nfd("séance.html"), gallery],
        ["été.png", "image composée"],
        [nfd("île.png"), "image décomposée"],
        // Deux pièces peuvent porter le même nom sous deux formes.
        [nfd("É/") + "ô.png", "pièce composée"],
        [nfd("É/ô.png"), "pièce décomposée"],
        ["ù.txt", "NFC"],
        [nfd("ù.txt"), "NFD"],
        [
          nfd("É/double.html"),
          forms
            .map((form) => `<img src="${"ô.png".normalize(form)}">`)
            .join(""),
        ],
      ].map(([name, body]) => [name, Buffer.from(body).toString("base64")]),
    ),
  ],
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

  // Un aperçu trop grand est refusé, mais l'original reste téléchargeable.
  for (const [path, original] of contractFiles.slice(0, 1)) {
    const file = (mode, headers) =>
      request(`/api/corpus/file?${new URLSearchParams({ path, mode })}`, {
        headers: {
          "sec-fetch-dest": "iframe",
          "sec-fetch-site": "same-origin",
          ...headers,
        },
      });
    for (const mode of ["html", "download"]) {
      const anonymous = await file(mode);
      assert.equal(anonymous.status, 401, mode);
      await anonymous.arrayBuffer();
    }
    const refused = await file("html", readerSession);
    // 413 pour le profil portable, 422 pour les profils historiques.
    assert.ok([413, 422].includes(refused.status), `aperçu ${refused.status}`);
    assert.deepEqual(await refused.json(), {
      error: "PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL",
    });
    const download = await file("download", readerSession);
    assert.equal(download.status, 200);
    assert.equal(await download.text(), original);
  }

  // Un lien ou une adresse retrouve son fichier, quelle que soit la forme des accents.
  const corpus = async (route, query, headers = {}) => {
    const response = await request(
      `/api/corpus${route}?${new URLSearchParams(query)}`,
      { headers: { ...readerSession, ...headers } },
    );
    const label = `${route} ${encodeURI(JSON.stringify(query))}`;
    assert.equal(response.status, 200, label);
    return response;
  };
  for (const form of forms) {
    const named = (name) => name.normalize(form);
    const folder = named("Études/");
    const archive = folder + named("pièces.zip");
    for (const name of images) {
      const path = folder + named(name);
      const info = await (await corpus("/file", { path })).json();
      assert.equal(info.path.normalize("NFC"), `Études/${name}`);
      assert.ok(info.neighbors.next);
      await (await corpus("/file", { path, mode: "download" })).arrayBuffer();
      const member = named(name);
      const piece = await corpus("/file", {
        path: archive,
        member,
        mode: "download",
      });
      assert.match(await piece.text(), /^image /);
      const stored = pieces.find((item) => item.normalize("NFC") === name);
      assert.ok(
        piece.headers
          .get("content-disposition")
          .endsWith(`''${encodeURIComponent(stored)}`),
      );
    }
    const inFrame = {
      "sec-fetch-dest": "iframe",
      "sec-fetch-site": "same-origin",
    };
    for (const query of [
      { path: folder + named("relevé.html"), mode: "html" },
      { path: archive, member: named("séance.html"), mode: "html" },
    ]) {
      const html = await (await corpus("/file", query, inFrame)).text();
      assert.equal(html.match(/src="data:image\/png;base64,/g)?.length, 4);
      assert.doesNotMatch(html, /fichier absent/);
    }
    const piece = await (
      await corpus("/file", { path: archive, member: named("séance.html") })
    ).json();
    assert.equal(piece.archivePath.normalize("NFC"), "Études/pièces.zip");
    assert.ok(piece.neighbors.previous || piece.neighbors.next);
    const listing = await (await corpus("", { prefix: folder })).json();
    assert.equal(listing.total, 4);
    assert.deepEqual(listing.folders, []);
    const documents = await (
      await send(
        "GET",
        `/api/document-catalog?${new URLSearchParams({ folder })}`,
        undefined,
        readerSession,
      )
    ).json();
    assert.equal(documents.total, 4);
    assert.deepEqual(documents.folders, ["Études/".normalize("NFC")]);
    const located = await (
      await corpus("/locate", { path: folder + named("séance.html") })
    ).json();
    assert.deepEqual(
      located.matches.map(({ archivePath, member }) =>
        [archivePath, member].map((name) => name.normalize("NFC")),
      ),
      [["Études/pièces.zip", "séance.html"]],
    );
  }

  for (const form of forms) {
    const path = "Études/ù.txt".normalize(form);
    const { matches } = await (await corpus("/locate", { path })).json();
    assert.equal(matches[0].member, "ù.txt".normalize(form));
    const both = await corpus(
      "/file",
      {
        path: "Études/pièces.zip",
        member: "É/double.html".normalize(form),
        mode: "html",
      },
      { "sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin" },
    );
    assert.deepEqual(
      [...(await both.text()).matchAll(/image\/png;base64,([^"]+)/g)].map(
        ([, body]) => Buffer.from(body, "base64").toString(),
      ),
      ["pièce composée", "pièce décomposée"],
    );
  }

  // Un texte UTF-16 se lit comme un texte UTF-8, dans le corpus et dans les notes.
  const text = async (mode) => {
    const response = await request(
      `/api/corpus/file?${new URLSearchParams({ path: "utf16.txt", mode })}`,
      { headers: readerSession },
    );
    assert.equal(response.status, 200, mode);
    return response.json();
  };
  assert.deepEqual(await text("preview"), {
    kind: "text",
    body: "Comparaison singulière\npage suivante",
    truncated: false,
    encoding: "UTF-16LE",
  });
  assert.equal(
    (await text("text")).body,
    "Comparaison singulière\fpage suivante",
  );
  await status(
    200,
    "POST",
    "/api/admin/import",
    {
      documents: [
        {
          sourceKey: "releve.md",
          dataBase64: utf16("# Relevé\nÉtalon boréal").toString("base64"),
        },
      ],
    },
    adminSession,
  );
  await status(200, "POST", "/api/admin/publish", {}, adminSession);
  const found = await send(
    "GET",
    "/api/documents?q=boreal",
    undefined,
    readerSession,
  );
  assert.deepEqual(
    (await found.json()).map(({ title, excerpt }) => ({ title, excerpt })),
    [{ title: "Relevé", excerpt: "Étalon boréal" }],
  );

  // Un accès n'exporte qu'une archive à la fois. La note est assez grande pour que
  // le premier export soit encore en cours quand les autres demandes arrivent.
  await status(
    200,
    "POST",
    "/api/admin/import",
    {
      documents: [
        {
          sourceKey: "export.bin",
          filename: "export.bin",
          dataBase64: Buffer.alloc(9 * 1024 * 1024, 1).toString("base64"),
        },
      ],
    },
    adminSession,
  );
  await status(200, "POST", "/api/admin/publish", {}, adminSession);
  const sameKey = await login("/api/session", reader);
  const exports = await Promise.all(
    [readerSession, sameKey, readerSession, sameKey].map(async (session) => {
      const response = await send("GET", "/api/export", undefined, session);
      const body = await response.arrayBuffer();
      if (response.status === 429)
        assert.equal(response.headers.get("retry-after"), "60");
      else assert.ok(body.byteLength > 12 * 1024 * 1024);
      return response.status;
    }),
  );
  assert.deepEqual(exports.sort(), [200, 429, 429, 429]);
  await status(200, "GET", "/api/export", undefined, readerSession);

  await managedKeysContract(request, admin, reader);

  await status(200, "DELETE", "/api/session", undefined, readerSession);
  await status(401, "GET", "/api/documents", undefined, readerSession);
  await status(200, "GET", "/api/admin/status", undefined, adminSession);

  // Plusieurs visiteurs peuvent partager une adresse : les demandes refusées de
  // l'un ne bloquent ni les clés valides ni les sessions ouvertes des autres.
  // Laisser ces essais en dernier : ils épuisent la limite des mauvaises clés.
  for (const [method, path, body] of [
    ["POST", "/api/session", { token: "mauvaise-cle" }],
    ["GET", "/api/admin/status"],
    ["GET", "/api/admin/session"],
  ]) {
    const statuses = new Set();
    for (let attempt = 0; attempt < 125; attempt++) {
      const response = await send(method, path, body);
      statuses.add(response.status);
      await response.arrayBuffer();
    }
    if (method === "POST") assert.deepEqual([...statuses], [401, 429]);
  }
  await status(200, "GET", "/api/admin/status", undefined, adminSession);
  await status(200, "GET", "/api/admin/session", undefined, adminSession);
  await login("/api/session", reader);
  await login("/api/admin/session", admin);
}
