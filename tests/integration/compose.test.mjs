import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../..", import.meta.url));
// The CI always has Compose. Rendering a configuration needs no Docker engine.
const skip =
  !process.env.CI &&
  spawnSync("docker", ["compose", "version"]).status !== 0 &&
  "Docker Compose is not installed";

function render(args, env = {}) {
  const { PATH, HOME } = process.env;
  const result = spawnSync(
    "docker",
    // An empty file keeps a developer's own .env out of the result.
    [
      ...["compose", "-p", "fixture", "--env-file", "/dev/null"],
      ...[...args, "config", "--format", "json"],
    ],
    { cwd, env: { PATH, HOME, ...env }, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const { cahier } = JSON.parse(result.stdout).services;
  return { environment: cahier.environment, build: cahier.build.args };
}

test(
  "Compose keeps private defaults and opens the published port",
  { skip },
  () => {
    const { build, environment } = render(["-f", "compose.yaml"], {
      CAHIER_HOST_PORT: "3005",
    });
    assert.deepEqual(environment, {
      PRIVATE_MODE: "true",
      NEXT_PUBLIC_CAHIER_NAME: "",
      PUBLIC_APP_ORIGIN: "http://127.0.0.1:3005",
      SECURE_COOKIES: "false",
      CAHIER_TRUSTED_PROXY: "false",
    });
    assert.deepEqual(build, {
      NEXT_PUBLIC_CAHIER_NAME: "",
      PUBLIC_APP_ORIGIN: "",
    });
  },
);

test(
  "Compose passes the operator settings to the container and the build",
  { skip },
  () => {
    const settings = {
      NEXT_PUBLIC_CAHIER_NAME: `Fonds #1 "A" de l'été`,
      PUBLIC_APP_ORIGIN: "https://archives.example.test",
    };
    const { build, environment } = render(["-f", "compose.yaml"], {
      ...settings,
      SECURE_COOKIES: "true",
      CAHIER_TRUSTED_PROXY: "true",
    });
    assert.deepEqual(environment, {
      ...settings,
      PRIVATE_MODE: "true",
      SECURE_COOKIES: "true",
      CAHIER_TRUSTED_PROXY: "true",
    });
    assert.deepEqual(build, settings);
  },
);

test(
  "the private file prevails over the defaults and the shell",
  { skip },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "cahier-compose-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const file = join(directory, "instance.env");
    await writeFile(
      file,
      `NEXT_PUBLIC_CAHIER_NAME="Archives fictives"
PUBLIC_APP_ORIGIN=https://archives.example.test
SECURE_COOKIES=true
PRIVATE_MODE=false
`,
    );
    const remote = ["-f", "compose.yaml", "-f", "compose.remote.yaml"];
    const env = { CAHIER_CONTAINER_ENV_FILE: file, SECURE_COOKIES: "false" };
    const { environment } = render(remote, {
      ...env,
      // Absent from the file: the shell value remains.
      CAHIER_TRUSTED_PROXY: "true",
    });
    assert.deepEqual(environment, {
      NEXT_PUBLIC_CAHIER_NAME: "Archives fictives",
      PUBLIC_APP_ORIGIN: "https://archives.example.test",
      SECURE_COOKIES: "true",
      CAHIER_TRUSTED_PROXY: "true",
      // This protection cannot be removed from the file.
      PRIVATE_MODE: "true",
    });

    // The documented command also gives the file to the build.
    const { build } = render(["--env-file", file, ...remote], env);
    assert.deepEqual(build, {
      NEXT_PUBLIC_CAHIER_NAME: "Archives fictives",
      PUBLIC_APP_ORIGIN: "https://archives.example.test",
    });
  },
);
