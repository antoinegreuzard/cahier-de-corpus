import assert from "node:assert/strict";
import type { Api } from "./preview-deploy.ts";
import { targets } from "./preview-deploy.ts";

export async function cleanupPreviewEnvironments(
  github: Api,
  deleteEnvironment?: (name: string) => Promise<void>,
) {
  const environments: { name: string }[] = [];
  for (let page = 1; ; page++) {
    const result = await github(`/environments?per_page=100&page=${page}`);
    assert.ok(Array.isArray(result.environments));
    environments.push(...result.environments);
    if (result.environments.length < 100) break;
  }
  const deleted: string[] = [],
    pending: string[] = [];
  for (const { name } of environments) {
    // Vercel used to duplicate our per-PR records in a shared "Preview".
    // Retire that legacy environment only when no PR can still be using it.
    const legacy = name === "Preview";
    const match = /^Preview PR ([1-9][0-9]*)$/.exec(name);
    if (!legacy && (!match || !Number.isSafeInteger(Number(match[1]))))
      continue;
    const number = Number(match?.[1]);
    const closed = async () => {
      if (legacy) {
        const open = await github("/pulls?state=open&per_page=1");
        assert.ok(Array.isArray(open));
        return open.length === 0;
      }
      const pr = await github(`/pulls/${number}`);
      assert.equal(pr.number, number);
      return pr.state === "closed" && pr.head.repo?.id === targets.repoId;
    };
    if (!(await closed())) continue;
    if (!deleteEnvironment) {
      pending.push(name);
      continue;
    }
    // Read all pages before deleting records, so pagination cannot skip any.
    const deployments: {
      id: number;
      environment: string;
      transient_environment: boolean;
      production_environment: boolean;
      creator?: { login: string };
    }[] = [];
    for (let page = 1; ; page++) {
      const records = await github(
        `/deployments?environment=${encodeURIComponent(name)}&per_page=100&page=${page}`,
      );
      assert.ok(Array.isArray(records));
      deployments.push(...records);
      if (records.length < 100) break;
    }
    // Validate the entire set before the first mutation; never touch production.
    for (const record of deployments) {
      assert.equal(record.environment, name);
      assert.equal(record.production_environment, false);
      if (!legacy) assert.equal(record.transient_environment, true);
      assert.ok(Number.isSafeInteger(record.id) && record.id > 0);
      if (legacy) {
        assert.equal(record.creator?.login, "vercel[bot]");
        let identified = false;
        for (let page = 1; ; page++) {
          const statuses = await github(
            `/deployments/${record.id}/statuses?per_page=100&page=${page}`,
          );
          assert.ok(Array.isArray(statuses));
          for (const status of statuses) {
            if (!status.environment_url) continue;
            // Vercel uses immutable addresses and Git branch aliases. Accept
            // only this project's forms; no custom domain, query or credential.
            assert.match(
              status.environment_url,
              new RegExp(
                `^https://cahier-de-corpus-(?:[a-z0-9]{9}|git-[a-z0-9]+(?:-[a-z0-9]+)*)-${targets.teamSlug}\\.vercel\\.app/?$`,
              ),
            );
            identified = true;
          }
          if (statuses.length < 100) break;
        }
        assert.ok(
          identified,
          "Ancien aperçu Vercel non identifié : nettoyage arrêté.",
        );
      }
    }
    if (!(await closed())) continue;
    for (const { id } of deployments) {
      await github(`/deployments/${id}/statuses`, "POST", {
        state: "inactive",
        auto_inactive: false,
        description: legacy
          ? "Ancienne déclaration Vercel en double supprimée"
          : "Aperçu supprimé après fermeture de la PR",
      });
      await github(`/deployments/${id}`, "DELETE");
    }
    if (!(await closed())) continue;
    if (legacy) {
      const remaining = await github(
        "/deployments?environment=Preview&per_page=1&page=1",
      );
      assert.ok(Array.isArray(remaining));
      if (remaining.length) continue;
    }
    await deleteEnvironment(name);
    deleted.push(name);
  }
  return { deleted, pending };
}
