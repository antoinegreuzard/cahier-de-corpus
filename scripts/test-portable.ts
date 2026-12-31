import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { setTimeout } from "node:timers/promises";

const fixtures = {
  CAHIER_TEST_POSTGRES_PORT: "0",
  CAHIER_TEST_MARIADB_PORT: "0",
  CAHIER_TEST_LIBSQL_PORT: "0",
};

async function check(
  profile: string,
  tests: string[],
  sqlEnv: (engines: {
    postgres: string;
    mariadb: string;
    libsql: string;
  }) => Record<string, string>,
) {
  const project = `cahier-${profile}-${randomBytes(4).toString("hex")}`;
  const args = [
    "compose",
    "-f",
    "compose.sql.yaml",
    "-p",
    project,
    "--profile",
    "libsql",
  ];
  const env = { ...process.env, ...fixtures };
  const compose = (...command: string[]) =>
    spawnSync("docker", [...args, ...command], { env, stdio: "inherit" });
  function port(service: string, internal: string) {
    const result = spawnSync("docker", [...args, "port", service, internal], {
      env,
      encoding: "utf8",
    });
    const match = /^127\.0\.0\.1:(\d+)$/.exec(result.stdout?.trim() || "");
    if (result.status !== 0 || !match)
      throw new Error(`Port de test indisponible pour ${service}.`);
    return match[1];
  }
  try {
    if (compose("up", "-d", "--wait").status !== 0)
      throw new Error(
        `Démarrage des bases de test impossible pour ${profile}.`,
      );
    const engines = {
      postgres: `postgres://cahier_test:local-test-password@127.0.0.1:${port("postgres", "5432")}/cahier_test`,
      mariadb: `mysql://cahier_test:local-test-password@127.0.0.1:${port("mariadb", "3306")}/cahier_test`,
      libsql: `http://127.0.0.1:${port("libsql", "8080")}`,
    };
    for (let attempt = 0; ; attempt++) {
      try {
        const probe = await fetch(engines.libsql, {
          signal: AbortSignal.timeout(1000),
        });
        await probe.body?.cancel();
        break;
      } catch {
        if (attempt === 19)
          throw new Error("Base libSQL de test indisponible.");
        await setTimeout(250);
      }
    }
    const result = spawnSync(process.execPath, ["--test", ...tests], {
      env: {
        ...process.env,
        CAHIER_TEST_PORTABLE_LARGE:
          process.env.CAHIER_TEST_PORTABLE_LARGE || "1",
        ...sqlEnv(engines),
      },
      stdio: "inherit",
    });
    if (result.status !== 0)
      throw new Error(`Recette en échec pour ${profile}.`);
  } finally {
    compose("down");
  }
}

await check(
  "node",
  [
    "tests/integration/portable-database.test.mjs",
    "tests/integration/portable-runtime.test.mjs",
    "tests/integration/portable-notes.test.mjs",
    "tests/integration/portable-retention.test.mjs",
    "tests/integration/portable-resume.test.mjs",
    "tests/integration/portable-sync.test.mjs",
    "tests/integration/portable-encoding.test.mjs",
  ],
  ({ postgres, mariadb, libsql }) => ({
    CAHIER_TEST_POSTGRES_URL: postgres,
    CAHIER_TEST_MARIADB_URL: mariadb,
    CAHIER_TEST_LIBSQL_URL: libsql,
    CAHIER_TEST_POSTGRES_NOTES_URL: postgres,
    CAHIER_TEST_MARIADB_NOTES_URL: mariadb,
    CAHIER_TEST_RUNTIME_POSTGRES_URL: postgres,
    CAHIER_TEST_RUNTIME_MARIADB_URL: mariadb,
    CAHIER_TEST_RUNTIME_LIBSQL_URL: libsql,
  }),
);

await check(
  "cloudflare",
  [
    "tests/cloud/portable-worker.test.mjs",
    "tests/cloud/portable-corpus-sources.test.mjs",
  ],
  ({ postgres, mariadb }) => ({
    CAHIER_TEST_HYPERDRIVE_POSTGRES_URL: postgres,
    CAHIER_TEST_HYPERDRIVE_MARIADB_URL: mariadb,
  }),
);

await check(
  "vercel",
  ["tests/deployment/vercel-native.test.mjs"],
  ({ postgres, mariadb, libsql }) => ({
    CAHIER_TEST_VERCEL_POSTGRES_URL: postgres,
    CAHIER_TEST_VERCEL_MARIADB_URL: mariadb,
    CAHIER_TEST_VERCEL_LIBSQL_URL: libsql,
  }),
);
