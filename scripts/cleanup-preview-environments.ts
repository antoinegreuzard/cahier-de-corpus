import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { cleanupPreviewEnvironments } from "./github-preview-cleanup.ts";
import { targets, type Api } from "./preview-deploy.ts";

const token = process.env.GH_TOKEN;
assert.ok(token, "GH_TOKEN requis.");
const cleanupToken = process.env.GH_PREVIEW_ENV_CLEANUP_TOKEN;
const request = async (
  credential: string,
  path: string,
  method: string,
  body?: unknown,
) => {
  assert.ok(path.startsWith("/") && !path.startsWith("//"));
  const response = await fetch(
    `https://api.github.com/repos/${targets.repo}${path}`,
    {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: `Bearer ${credential}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  );
  // A concurrent/manual deletion is already the desired result.
  if (method === "DELETE" && response.status === 404) return;
  assert.ok(
    response.ok,
    `Nettoyage GitHub ${path} : HTTP ${response.status}. Vérifier les permissions du jeton de nettoyage (Administration : écriture).`,
  );
  if (response.status !== 204) return response.json();
};
const github: Api = (path, method = "GET", body) =>
  request(token, path, method, body);
const result = await cleanupPreviewEnvironments(
  github,
  cleanupToken
    ? async (name) => {
        // The additional token is sent only to this narrowly scoped DELETE.
        assert.match(name, /^(?:Preview|Preview PR [1-9][0-9]*)$/);
        await request(
          cleanupToken,
          `/environments/${encodeURIComponent(name)}`,
          "DELETE",
        );
      }
    : undefined,
);
for (const name of result.deleted)
  console.log(`Environnement GitHub ${name} supprimé.`);
if (result.pending.length) {
  const message =
    `Nettoyage GitHub en attente : ${result.pending.join(", ")}. ` +
    "Configurer le secret GH_PREVIEW_ENV_CLEANUP_TOKEN dans l’environnement privé de préproduction, limité à ce dépôt avec Administration : écriture, puis relancer Aperçus isolés.";
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `${message}\n`);
  throw new Error(message);
}
