// Deployment tests run in isolated processes and never use ambient real settings.
Object.assign(process.env, {
  VERCEL_PROJECT_ID: "prj_fixtureProduction",
  VERCEL_ORG_ID: "team_fixture",
  GITHUB_REPOSITORY: "fixture-org/lettre-maria",
  GITHUB_REPOSITORY_ID: "987654",
  MARIA_PREVIEW_CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  MARIA_PREVIEW_WORKERS_SUBDOMAIN: "maria-fixture",
  MARIA_PREVIEW_VERCEL_TEAM_SLUG: "fixture-team",
});
