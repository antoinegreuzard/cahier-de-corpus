import { test, expect } from "../helpers/browser-fixtures.mjs";
import AxeBuilder from "@axe-core/playwright";
import { corpusFileUrl } from "../../shared/page-paths.ts";
import { corpusUrl } from "../../shared/corpus.ts";
import { corpusMime } from "../../server/corpus-reader.ts";
import { docxPreview } from "../../server/file-preview.ts";
import { sampleWord } from "../helpers/format-fixtures.mjs";

const snapshot = "format-publication";
async function open(
  page,
  fixtures,
  path,
  preview,
  { member = "", status = 200, highlight = "" } = {},
) {
  await fixtures([
    {
      path: corpusFileUrl(path, snapshot, "preview", member),
      json: preview,
      status,
    },
    {
      path: corpusFileUrl(path, snapshot, "info", member),
      json: {
        path: member || path,
        snapshot,
        mime: corpusMime(member || path),
        bytes: 2048,
        version: 3,
        history: [],
      },
    },
    { path: "/api/corpus/relations?", prefix: true, json: null },
  ]);
  const r = await page.request.post("/api/session", {
    data: { token: process.env.E2E_VIEWER_TOKEN },
  });
  expect(r.ok()).toBe(true);
  await page.goto(
    corpusUrl(path, snapshot) +
      (member ? `&member=${encodeURIComponent(member)}` : "") +
      (highlight ? `&highlight=${encodeURIComponent(highlight)}` : ""),
  );
}
const text = (body, truncated = false) => ({
  kind: "text",
  body,
  truncated,
  encoding: "UTF-8",
});
async function noOverflow(page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}

test("CSV reader: quoted multiline cells, safe formula text, sorting, filtering, paging and responsive keyboard access", async ({
  page,
  fixtures,
}) => {
  const csv =
    'Nom;Valeur;Note\r\nBêta;2;=1+1\r\nAlpha;10;"Deux lignes\navec ; et ""guillemets"""\r\n' +
    Array.from(
      { length: 60 },
      (_, i) => `Échantillon ${i + 1};${100 + i};<script>alert(1)</script>`,
    ).join("\r\n");
  await open(page, fixtures, "Formats/mesures.csv", text(csv), {
    highlight: "nom alpha",
  });
  const preview = page.getByRole("region", { name: "Aperçu du fichier" });
  await expect(preview.locator("th mark")).toHaveText("Nom");
  await expect(preview.locator("td mark")).toHaveText("Alpha");
  await expect(
    preview.getByRole("cell", { name: "=1+1", exact: true }),
  ).toBeVisible();
  await expect(
    preview.getByRole("cell", { name: 'Deux lignes avec ; et "guillemets"' }),
  ).toBeVisible();
  await expect(preview.locator("tbody tr")).toHaveCount(50);
  await preview.getByRole("button", { name: "Suivant", exact: true }).click();
  await expect(preview.locator("tbody tr")).toHaveCount(12);
  await preview
    .getByRole("combobox", { name: "Trier les lignes" })
    .selectOption("1");
  await expect(preview.locator("tbody tr").first()).toContainText("Bêta");
  await preview.getByRole("button", { name: "Ordre croissant" }).click();
  await expect(preview.locator("tbody tr").first()).toContainText(
    "Échantillon 60",
  );
  await preview
    .getByRole("searchbox", { name: "Filtrer les lignes" })
    .fill("beta");
  await expect(preview.locator("tbody tr")).toHaveCount(1);
  await preview
    .getByRole("searchbox", { name: "Filtrer les lignes" })
    .fill("absent");
  await expect(preview.getByRole("status").first()).toContainText(
    "Aucune ligne",
  );
  await preview.getByRole("searchbox", { name: "Filtrer les lignes" }).fill("");
  await preview
    .getByRole("combobox", { name: "Trier les lignes" })
    .selectOption("-1");
  for (const [width, height] of [
    [320, 740],
    [390, 844],
    [768, 1024],
    [844, 390],
    [1280, 800],
    [1920, 1080],
  ]) {
    await page.setViewportSize({ width, height });
    await noOverflow(page);
    if (width === 320) {
      const scroll = preview.getByRole("region", {
        name: "Tableau défilant horizontalement",
      });
      await scroll.focus();
      await page.keyboard.press("ArrowRight");
      await expect(scroll).toBeFocused();
    }
  }
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze()
    ).violations,
  ).toEqual([]);
  await page.screenshot({ path: test.info().outputPath("csv-desktop.png") });
  await page.setViewportSize({ width: 320, height: 740 });
  await page.screenshot({ path: test.info().outputPath("csv-mobile.png") });
  await preview
    .getByRole("checkbox", { name: "Première ligne : en-têtes" })
    .uncheck();
  await expect(
    preview.getByRole("columnheader", { name: "Colonne 1" }),
  ).toBeVisible();
  await preview.getByRole("combobox", { name: "Séparateur" }).selectOption(",");
  await expect(preview.getByRole("columnheader")).toHaveCount(1);
  await preview.getByRole("button", { name: "Texte brut" }).click();
  await expect(preview.locator("code")).toContainText("Nom;Valeur;Note");
  expect(await page.locator(".file-preview script").count()).toBe(0);
});

test("source code and JSON preserve original strings and large integers, with bounded rendering and no execution", async ({
  page,
  fixtures,
}) => {
  await open(
    page,
    fixtures,
    "Formats/comparer.py",
    text(
      'def comparer(a):\n    return "<img src=x onerror=alert(1)>"\n' +
        Array.from({ length: 205 }, (_, i) => `# observation ${i}`).join("\n"),
    ),
  );
  await expect(page.locator(".hljs-keyword").first()).toHaveText("def");
  await expect(page.locator(".source-preview img")).toHaveCount(0);
  const pages = page.getByRole("navigation", { name: "Pages du texte" });
  await pages.getByRole("button", { name: "Suivant" }).click();
  await expect(pages.getByRole("status")).toHaveText("101–200 / 207");
  await page.getByRole("checkbox", { name: "Retour à la ligne" }).check();
  await expect(page.locator(".source-numbers")).not.toBeVisible();
  await page.setViewportSize({ width: 320, height: 740 });
  await noOverflow(page);
  await open(
    page,
    fixtures,
    "Formats/precision.json",
    text(
      '{"n":9007199254740993,"str":"<script>alert(1)</script>","data":[true,null]}',
    ),
  );
  await expect(page.locator("code")).toContainText("9007199254740993");
  await expect(page.locator("code")).toContainText("\n");
  await page.getByRole("button", { name: "Texte brut" }).click();
  await expect(page.locator("code")).toHaveText(
    '{"n":9007199254740993,"str":"<script>alert(1)</script>","data":[true,null]}',
  );
  await open(
    page,
    fixtures,
    "Formats/entries.jsonl",
    text(
      '{"a":1}\ninvalid\n' +
        Array.from({ length: 21 }, (_, i) => JSON.stringify({ index: i })).join(
          "\n",
        ),
    ),
    { highlight: "invalid index" },
  );
  await expect(page.locator(".json-records summary mark").first()).toHaveText(
    "invalid",
  );
  await page.getByText("Ligne 2 · JSON invalide").click();
  await expect(page.locator(".json-records code")).toHaveText("invalid");
  await expect(page.locator(".json-records code mark")).toHaveText("invalid");
  await page
    .getByRole("navigation", { name: "Pages des entrées JSONL" })
    .getByRole("button", { name: "Suivant" })
    .click();
  await expect(page.locator(".json-records details")).toHaveCount(3);
  await expect(page.locator(".json-records summary mark")).toHaveText([
    "index",
    "index",
    "index",
  ]);
  await noOverflow(page);
});

test("DOCX reader renders semantic blocks and ZIP provenance, remains accessible and never interprets document markup", async ({
  page,
  fixtures,
}) => {
  const preview = await docxPreview(sampleWord);
  await open(page, fixtures, "Formats/pieces.zip", preview, {
    member: "rapport.docx",
  });
  await expect(
    page.getByRole("heading", { name: "Rapport de comparaison" }),
  ).toBeVisible();
  await expect(page.locator(".word-preview strong")).toContainText(
    "Texte accentué",
  );
  await expect(page.locator(".word-preview script")).toHaveCount(0);
  await expect(
    page.getByRole("cell", { name: "42", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Télécharger cette pièce" }),
  ).toHaveAttribute(
    "href",
    corpusFileUrl("Formats/pieces.zip", snapshot, "download", "rapport.docx"),
  );
  await expect(page.getByRole("link", { name: /← Archive/ })).toHaveAttribute(
    "href",
    corpusUrl("Formats/pieces.zip", snapshot),
  );
  for (const width of [320, 390, 768, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await noOverflow(page);
  }
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze()
    ).violations,
  ).toEqual([]);
  await page.screenshot({ path: test.info().outputPath("docx-desktop.png") });
  await open(page, fixtures, "Formats/long.docx", {
    kind: "docx",
    blocks: Array.from({ length: 101 }, (_, i) => ({
      kind: "paragraph",
      runs: [{ text: `Paragraphe ${i + 1}` }],
    })),
  });
  await page
    .getByRole("navigation", { name: "Pages de l’aperçu DOCX" })
    .getByRole("button", { name: "Suivant" })
    .click();
  await expect(page.locator(".word-preview p")).toHaveText("Paragraphe 101");
});

test("empty, partial, malformed and binary files give explicit fallbacks while keeping downloads available", async ({
  page,
  fixtures,
}) => {
  await open(page, fixtures, "Formats/README", text(""));
  await expect(page.getByText("Ce fichier est vide.")).toBeVisible();
  await open(page, fixtures, "Formats/data.json", text('{"truncated":', true));
  await expect(page.getByText(/Aperçu partiel/)).toBeVisible();
  await expect(page.getByText(/Le JSON est incomplet/)).toBeVisible();
  await open(page, fixtures, "Formats/unreadable.docx", {
    kind: "unavailable",
    reason: "Document chiffré, utilisez l’original.",
  });
  await expect(
    page.getByText("Document chiffré, utilisez l’original."),
  ).toBeVisible();
  await open(
    page,
    fixtures,
    "Formats/network.csv",
    { error: "Indisponible" },
    { status: 503 },
  );
  await expect(page.locator(".notice[role=alert]")).toContainText(
    "Le téléchargement reste disponible",
  );
  const requests = [];
  page.on("request", (r) => {
    if (r.url().includes("mode=preview")) requests.push(r.url());
  });
  for (const extension of ["bin", "pt", "traineddata"]) {
    await open(page, fixtures, `Formats/special.${extension}`, {});
    await expect(
      page.getByRole("heading", { name: "Fichier spécialisé" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Télécharger l’original" }),
    ).toBeVisible();
  }
  expect(requests).toEqual([]);
});

test("standalone imported CSV notes use the same styled reader and keep their original download", async ({
  page,
}) => {
  const headers = { authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` };
  const imported = await page.request.post("/api/admin/import", {
    headers,
    data: {
      documents: [
        {
          sourceKey: "Formats/imported.csv",
          filename: "imported.csv",
          title: "Tableau importé autonome",
          content: "Nom,Valeur\nAlpha,42",
          category: "sources",
        },
      ],
    },
  });
  expect(imported.ok()).toBe(true);
  expect(
    (await page.request.post("/api/admin/publish", { headers, data: {} })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post("/api/session", {
        data: { token: process.env.E2E_VIEWER_TOKEN },
      })
    ).ok(),
  ).toBe(true);
  await page.goto("/documents?q=Tableau+importé+autonome");
  await page.locator(".document-card").first().click();
  await expect(
    page.getByRole("cell", { name: "42", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Fichier original", exact: true }),
  ).toBeVisible();
});

test("CSV preview limits and ambiguous rows are explicit, with literal text still accessible", async ({
  page,
  fixtures,
}) => {
  await open(
    page,
    fixtures,
    "Formats/large.csv",
    text(
      "Nom,Valeur\n" +
        Array.from({ length: 5010 }, (_, i) => `${i},${i}`).join("\n"),
      true,
    ),
  );
  await expect(page.getByText(/5 000 premières lignes/)).toBeVisible();
  await expect(page.locator(".preview-table caption")).toHaveText(
    "5 000 lignes dans l’aperçu",
  );
  await open(
    page,
    fixtures,
    "Formats/malformed.csv",
    text('Nom,Valeur\nAlpha,"incomplet'),
  );
  await expect(page.getByText(/lignes ambiguës ou incomplètes/)).toBeVisible();
  await page.getByRole("button", { name: "Texte brut" }).click();
  await expect(page.locator("code")).toContainText('Alpha,"incomplet');
});

test("Markdown links in a ZIP start from the stored name, whatever the form of the address", async ({
  page,
  fixtures,
}) => {
  const path = "Formats/pieces.zip";
  const member = "É/note.md";
  const stored = member.normalize("NFD");
  const image = "É/ô.png".normalize("NFD");
  const target = "É/suite.md".normalize("NFD");
  await fixtures([
    {
      path: corpusFileUrl(path, snapshot, "info", member),
      json: {
        path: stored,
        archivePath: path,
        snapshot,
        mime: "text/markdown",
        bytes: 60,
        version: 1,
        history: [],
      },
    },
    {
      path: corpusFileUrl(path, snapshot, "text", member),
      json: {
        body: `![Plan](${"ô.png".normalize("NFD")})\n\n[Suite](suite.md)`,
      },
    },
  ]);
  const r = await page.request.post("/api/session", {
    data: { token: process.env.E2E_VIEWER_TOKEN },
  });
  expect(r.ok()).toBe(true);
  await page.goto(
    `${corpusUrl(path, snapshot)}&member=${encodeURIComponent(member)}`,
  );
  await expect(page.getByRole("img", { name: "Plan" })).toHaveAttribute(
    "src",
    corpusFileUrl(path, snapshot, "view", image),
  );
  await expect(
    page.getByRole("link", { name: "Suite", exact: true }),
  ).toHaveAttribute(
    "href",
    `${corpusUrl(path, snapshot)}&member=${encodeURIComponent(target)}&fragment=`,
  );
});
