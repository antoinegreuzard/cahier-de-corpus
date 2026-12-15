import assert from "node:assert/strict";
import { previewName } from "../shared/preview.ts";
import type { Api, PreviewPR } from "./preview-deploy.ts";

export type PreviewBotId = { enabled: boolean; preserveSecret: boolean };

// Inspect metadata only. Sensitive Vercel values and Worker secrets are never read.
export async function previewBotId(
  vercel: Api,
  cf: Api,
  pr: PreviewPR,
  projectId: string,
  workerExists: boolean,
): Promise<PreviewBotId> {
  const { envs } = await vercel(
    `/v10/projects/${projectId}/env?gitBranch=${encodeURIComponent(pr.head.ref)}`,
  );
  const scoped = (key: string) => {
    const matches = envs.filter(
      (e: { key: string; target: string[]; gitBranch?: string }) =>
        e.key === key &&
        e.target.includes("preview") &&
        (!e.gitBranch || e.gitBranch === pr.head.ref),
    );
    assert.ok(matches.length <= 1, "Configuration BotID Preview ambiguë.");
    const env = matches[0];
    if (env) {
      assert.ok(
        env.gitBranch === pr.head.ref &&
          env.target.length === 1 &&
          !env.customEnvironmentIds?.length,
        "BotID doit être limité à la branche et à l’environnement Preview.",
      );
    }
    return env;
  };
  const flag = scoped("CAHIER_BOTID_ENABLED");
  if (flag)
    assert.ok(
      flag.type === "plain" && ["true", "false"].includes(flag.value),
      "CAHIER_BOTID_ENABLED doit être une variable plain true ou false.",
    );
  const enabled = flag?.value === "true";
  const secret = scoped("CAHIER_BOTID_SECRET");
  if (enabled)
    assert.ok(
      secret?.type === "sensitive",
      "Configurer le secret BotID sensible de cette branche avant le déploiement.",
    );

  const name = previewName(String(pr.number));
  const bindings = workerExists
    ? (await cf(`/workers/scripts/${name}/settings`)).bindings
    : [];
  if (workerExists) {
    assert.ok(
      bindings.some(
        (b: { name: string; type: string; text?: string }) =>
          b.name === "APP_ENV" &&
          b.type === "plain_text" &&
          b.text === "preview",
      ),
      "Conservation BotID limitée au Worker de préproduction.",
    );
    assert.ok(
      bindings.every(
        (b: { type: string; script_name?: string }) =>
          b.type !== "durable_object_namespace" ||
          !b.script_name ||
          b.script_name === name,
      ),
      "Namespace externe interdit.",
    );
  }
  const required = bindings.find(
    (b: { name: string }) => b.name === "CAHIER_BOTID_REQUIRED",
  );
  if (required)
    assert.ok(
      required.type === "plain_text" &&
        ["true", "false"].includes(required.text),
      "CAHIER_BOTID_REQUIRED doit être un flag lisible true ou false.",
    );
  assert.ok(
    required?.text !== "true" || enabled,
    "Refus de désactiver BotID : aligner explicitement les flags Vercel et Worker.",
  );
  const workerSecret = bindings.find(
    (b: { name: string }) => b.name === "CAHIER_BOTID_SECRET",
  );
  if (workerSecret)
    assert.equal(
      workerSecret.type,
      "secret_text",
      "Secret BotID Worker invalide.",
    );
  const preserveSecret = !!workerSecret;
  assert.ok(
    !enabled || preserveSecret,
    "Configurer le secret BotID du Worker avant d’activer la Preview.",
  );
  return { enabled, preserveSecret };
}
