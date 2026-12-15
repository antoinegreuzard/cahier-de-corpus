import { resolve } from "node:path";
import { stageVercel } from "./vercel-stage.ts";

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} est requis pour le déploiement.`);
  return value;
};
const origin = await stageVercel(
  {
    root: resolve("."),
    projectId: required("VERCEL_PROJECT_ID"),
    teamId: required("VERCEL_ORG_ID"),
    token: required("VERCEL_TOKEN"),
    commit: required("GITHUB_SHA"),
    repoId: required("GITHUB_REPOSITORY_ID"),
    backend: required("CAHIER_BACKEND_URL"),
    publicOrigin: process.env.PUBLIC_APP_ORIGIN,
  },
  undefined,
  undefined,
  (id) => console.error(`Déploiement Vercel préparé : ${id}.`),
);
// Only the verified origin is written to stdout for GITHUB_OUTPUT.
console.log(origin);
