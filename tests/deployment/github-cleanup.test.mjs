import "../helpers/deployment-targets.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { cleanupPreviewEnvironments } from "../../scripts/github-preview-cleanup.ts";
import { targets } from "../../scripts/preview-deploy.ts";

function fixture({
  names = ["Preview PR 42"],
  records = [],
  open = [],
  statuses = [],
} = {}) {
  const calls = [];
  const prs = new Map([
    [42, { state: "closed", head: { repo: { id: targets.repoId } } }],
    [43, { state: "open", head: { repo: { id: targets.repoId } } }],
    [44, { state: "closed", head: { repo: { id: 999 } } }],
  ]);
  const api = async (path, method = "GET", body) => {
    calls.push({ path, method, body });
    const url = new URL(path, "https://api.github.com");
    const pageSize = Number(url.searchParams.get("per_page")) || 100;
    const offset = ((Number(url.searchParams.get("page")) || 1) - 1) * pageSize;
    if (url.pathname === "/environments")
      return {
        environments: names
          .slice(offset, offset + 100)
          .map((name) => ({ name })),
      };
    if (url.pathname.startsWith("/pulls/")) {
      const number = Number(path.split("/").at(-1));
      return { number, ...prs.get(number) };
    }
    if (url.pathname === "/pulls") return open.slice(0, 1);
    if (url.pathname === "/deployments")
      return records.slice(offset, offset + pageSize);
    if (method === "GET" && url.pathname.endsWith("/statuses"))
      return statuses.slice(offset, offset + pageSize);
    if (method === "POST") {
      assert.equal(body.state, "inactive");
      assert.equal(body.auto_inactive, false);
      return {};
    }
    if (method === "DELETE") {
      const id = Number(path.split("/").at(-1));
      records.splice(
        records.findIndex((record) => record.id === id),
        1,
      );
      return;
    }
    throw new Error(`Unexpected path ${path}`);
  };
  return { api, calls, prs };
}
const record = (id) => ({
  id,
  environment: "Preview PR 42",
  transient_environment: true,
  production_environment: false,
});

const legacyRecord = (id) => ({
  ...record(id),
  environment: "Preview",
  transient_environment: false,
  creator: { login: "vercel[bot]" },
});
const legacyStatus = {
  environment_url: "https://cahier-de-corpus-ejiqgg8um-fixture-team.vercel.app",
};

test("legacy Vercel Preview is retired only after all PRs close, with paginated ownership evidence and idempotent cleanup", async () => {
  const names = ["Preview", "production", "Production"];
  const { api, calls } = fixture({
    names,
    records: Array.from({ length: 101 }, (_, i) => legacyRecord(i + 1)),
    statuses: [
      ...Array.from({ length: 100 }, () => ({})),
      legacyStatus,
      {
        environment_url:
          "https://cahier-de-corpus-git-fix-vercel-consolidate-581ae1-fixture-team.vercel.app",
      },
    ],
  });
  const removed = [];
  assert.deepEqual(
    await cleanupPreviewEnvironments(api, async (name) => {
      assert.equal(calls.filter((c) => c.method === "DELETE").length, 101);
      removed.push(name);
      names.splice(names.indexOf(name), 1);
    }),
    { deleted: ["Preview"], pending: [] },
  );
  assert.deepEqual(removed, ["Preview"]);
  assert.deepEqual(
    await cleanupPreviewEnvironments(api, async () => {
      assert.fail("Already removed");
    }),
    { deleted: [], pending: [] },
  );
  assert.ok(
    calls.some(
      (c) => c.path === "/deployments/101/statuses?per_page=100&page=2",
    ),
  );
});

test("a live or newly opened PR keeps the shared legacy Preview untouched", async () => {
  for (const initiallyOpen of [true, false]) {
    const open = initiallyOpen ? [{ number: 43 }] : [];
    const { api, calls } = fixture({
      names: ["Preview"],
      records: [legacyRecord(1)],
      statuses: [legacyStatus],
      open,
    });
    const changing = async (...args) => {
      const result = await api(...args);
      if (!initiallyOpen && args[0].startsWith("/deployments?"))
        open.push({ number: 43 });
      return result;
    };
    assert.deepEqual(
      await cleanupPreviewEnvironments(changing, async () => {
        assert.fail("Active preview must not be deleted");
      }),
      { deleted: [], pending: [] },
    );
    assert.ok(calls.every((c) => c.method === "GET"));
  }
});

test("legacy cleanup rejects production, foreign creators and unverified or unrelated URLs before any mutation", async () => {
  for (const [changed, statuses] of [
    [{ production_environment: true }, [legacyStatus]],
    [{ creator: { login: "someone-else" } }, [legacyStatus]],
    [{ environment: "production" }, [legacyStatus]],
    [{}, []],
    [
      {},
      [
        {
          environment_url: "https://other-abcdefghi-fixture-team.vercel.app",
        },
      ],
    ],
    [{}, [{ environment_url: "https://cahier.example.test" }]],
    [
      {},
      [{ environment_url: legacyStatus.environment_url + "?secret=example" }],
    ],
    [
      {},
      [
        {
          environment_url:
            "https://cahier-de-corpus-git-main-another-team.vercel.app",
        },
      ],
    ],
  ]) {
    const { api, calls } = fixture({
      names: ["Preview"],
      records: [legacyRecord(1), { ...legacyRecord(2), ...changed }],
      statuses,
    });
    await assert.rejects(
      cleanupPreviewEnvironments(api, async () => {
        assert.fail("Unverified environment must not be deleted");
      }),
    );
    assert.ok(calls.every((c) => c.method === "GET"));
  }
});

test("legacy cleanup requires administrative permission and resumes with an empty environment", async () => {
  const { api, calls } = fixture({ names: ["Preview"] });
  assert.deepEqual(await cleanupPreviewEnvironments(api), {
    deleted: [],
    pending: ["Preview"],
  });
  assert.ok(calls.every((c) => c.method === "GET"));
  assert.deepEqual(
    await cleanupPreviewEnvironments(api, async (name) => {
      assert.equal(name, "Preview");
    }),
    { deleted: ["Preview"], pending: [] },
  );
});

test("a new deployment recorded during legacy cleanup prevents deletion of the shared environment", async () => {
  const records = [legacyRecord(1)];
  const { api } = fixture({
    names: ["Preview"],
    records,
    statuses: [legacyStatus],
  });
  const changing = async (...args) => {
    const result = await api(...args);
    if (args[1] === "DELETE") records.push(legacyRecord(2));
    return result;
  };
  assert.deepEqual(
    await cleanupPreviewEnvironments(changing, async () => {
      assert.fail("Concurrent deployment must be retained");
    }),
    { deleted: [], pending: [] },
  );
});

test("cleanup paginates environments and deployment records, retires each deployment before removing only the closed PR environment", async () => {
  const { api, calls } = fixture({
    names: [
      ...Array.from({ length: 100 }, (_, i) => `production-${i}`),
      "production",
      "Preview PR 43",
      "Preview PR 44",
      "Preview PR 42",
      "Preview PR 42/production",
      "Preview PR 042",
    ],
    records: Array.from({ length: 101 }, (_, i) => record(i + 1)),
  });
  const removed = [];
  const result = await cleanupPreviewEnvironments(api, async (name) => {
    assert.equal(calls.filter((c) => c.method === "DELETE").length, 101);
    removed.push(name);
  });
  assert.deepEqual(result, { deleted: ["Preview PR 42"], pending: [] });
  assert.deepEqual(removed, ["Preview PR 42"]);
  assert.ok(calls.some((c) => c.path === "/environments?per_page=100&page=2"));
  const mutations = calls.filter((c) => c.method !== "GET");
  assert.equal(mutations.length, 202);
  for (let i = 0; i < 101; i++) {
    assert.equal(mutations[i * 2].path, `/deployments/${i + 1}/statuses`);
    assert.equal(mutations[i * 2 + 1].path, `/deployments/${i + 1}`);
  }
});

test("missing administrative permission leaves an explicit pending cleanup and performs no mutation", async () => {
  const { api, calls } = fixture();
  assert.deepEqual(await cleanupPreviewEnvironments(api), {
    deleted: [],
    pending: ["Preview PR 42"],
  });
  assert.ok(calls.every((c) => c.method === "GET"));
});

test("production, foreign and malformed deployment records fail closed before any deletion", async () => {
  for (const invalid of [
    { production_environment: true },
    { environment: "production" },
    { transient_environment: false },
    { id: -1 },
  ]) {
    const { api, calls } = fixture({
      records: [record(1), { ...record(2), ...invalid }],
    });
    await assert.rejects(
      cleanupPreviewEnvironments(api, async () => {
        assert.fail("Environment must not be deleted");
      }),
    );
    assert.ok(calls.every((c) => c.method === "GET"));
  }
});

test("a PR reopened during inventory is excluded from cleanup", async () => {
  const { api, calls, prs } = fixture({ records: [record(1)] });
  const changing = async (...args) => {
    const result = await api(...args);
    if (args[0].startsWith("/deployments?")) prs.get(42).state = "open";
    return result;
  };
  assert.deepEqual(
    await cleanupPreviewEnvironments(changing, async () => {
      assert.fail("Reopened PR must not be deleted");
    }),
    { deleted: [], pending: [] },
  );
  assert.ok(calls.every((c) => c.method === "GET"));
});

test("cleanup resumes after an environment deletion failure even when its deployments are already gone", async () => {
  const names = ["Preview PR 42"];
  const { api, calls } = fixture({ names, records: [record(1)] });
  await assert.rejects(
    cleanupPreviewEnvironments(api, async () => {
      throw new Error("Permission missing");
    }),
    /Permission missing/,
  );
  assert.deepEqual(
    await cleanupPreviewEnvironments(api, async () => {
      names.splice(0);
    }),
    { deleted: ["Preview PR 42"], pending: [] },
  );
  assert.deepEqual(
    await cleanupPreviewEnvironments(api, async () => {
      assert.fail("Already deleted");
    }),
    { deleted: [], pending: [] },
  );
  assert.equal(calls.filter((c) => c.method === "DELETE").length, 1);
});
