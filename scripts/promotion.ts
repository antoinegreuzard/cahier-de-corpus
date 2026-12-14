import assert from "node:assert/strict";

export interface Deployment {
  id: string;
  url: string;
  projectId: string;
  target: string;
  readyState: string;
  meta?: { githubCommitSha?: string };
}

export function verifyPromotion(
  deployment: Deployment,
  expected: { origin: string; projectId: string; commit: string },
) {
  assert.ok(
    deployment.id.startsWith("dpl_"),
    "Identifiant de déploiement invalide.",
  );
  assert.equal(
    `https://${deployment.url}`,
    expected.origin,
    "URL de déploiement différente.",
  );
  assert.equal(
    deployment.projectId,
    expected.projectId,
    "Projet Vercel différent.",
  );
  assert.equal(
    deployment.target,
    "production",
    "Seul un build de production peut être promu.",
  );
  assert.equal(
    deployment.readyState,
    "READY",
    "Le déploiement doit être prêt.",
  );
  assert.equal(
    deployment.meta?.githubCommitSha,
    expected.commit,
    "Le commit déployé doit être celui vérifié par la CI.",
  );
}
