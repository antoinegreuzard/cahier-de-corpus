import { appendFileSync } from "node:fs";

import { backendOrigin } from "../shared/backend.ts";

const audience = "cahier-de-corpus-r2-copy";
const corpusBytesLimit = 4 * 1024 ** 3;
const minute = 60_000;
const lookback = 31 * 24 * 60 * minute;
const freeLimits = { rowsRead: 3_300_000, rowsWritten: 53_000 };
const paidLimits = { rowsRead: 10_000_000, rowsWritten: 300_000 };
const maxPaidBatches = 12;
const lastBatchStart = 10 * minute;
const r2Limits = { bytes: 9_000_000_000, requests: 900_000 };
// Reconcile the entire inventory only on exhaustion (~210,000 reads).
const reserve = { rowsRead: 250_000, rowsWritten: 2_000 };
const query = `query($accountId:string!,$start:Time!,$now:Time!,$r2Start:Time!){
  viewer { accounts(filter:{accountTag:$accountId}) {
    accountTag
    totals:durableObjectsPeriodicGroups(filter:{datetime_geq:$start,datetime_lt:$now},limit:1) {
      sum { rowsRead rowsWritten }
    }
    latest:durableObjectsPeriodicGroups(filter:{datetime_geq:$start,datetime_lt:$now},orderBy:[datetimeMinute_DESC],limit:4) {
      dimensions { datetimeMinute }
      sum { rowsRead rowsWritten }
    }
    operations:r2OperationsAdaptiveGroups(filter:{datetime_geq:$r2Start,datetime_lt:$now},limit:1) {
      sum { requests }
    }
    storage:r2StorageAdaptiveGroups(filter:{datetime_geq:$r2Start,datetime_lt:$now},limit:100) {
      dimensions { bucketName }
      max { metadataSize payloadSize }
    }
  } }
}`;

function utcDayStart(time) {
  return new Date(time).setUTCHours(0, 0, 0, 0);
}

function cooldown(time) {
  const dayMinutes = (time - utcDayStart(time)) / minute;
  return dayMinutes < 10 || dayMinutes >= 23 * 60 + 55;
}

function cloudflareAccount(env) {
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  if (!/^[a-f0-9]{32}$/.test(account || ""))
    throw new Error("CLOUDFLARE_ACCOUNT_REQUIRED");
  return account;
}

const whole = (value) => Number.isSafeInteger(value) && value >= 0;
const validSum = (sum) => whole(sum?.rowsRead) && whole(sum?.rowsWritten);
const utc = (time) => new Date(time).toISOString().replace(".000Z", "Z");
const pause = (reason, usage) => ({
  status: "paused",
  reason,
  copied: 0,
  usage,
});

async function json(request, url, init, source, timeout = 20_000) {
  let response;
  try {
    response = await request(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new Error(`${source}_REQUEST_FAILED`);
  }
  if (!response.ok) throw new Error(`${source}_HTTP_${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new Error(`${source}_INVALID_JSON`);
  }
}

function freeProfile(reason) {
  return { name: "free", limits: freeLimits, maxBatches: 1, reason };
}

function optInUntil(raw) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(raw || ""))
    return NaN;
  const until = Date.parse(raw);
  return Number.isFinite(until) &&
    (utc(until) === raw || new Date(until).toISOString() === raw)
    ? until
    : NaN;
}

async function migrationProfile(env, request, clock) {
  const until = optInUntil(env.CORPUS_R2_PAID_UNTIL);
  if (!Number.isFinite(until) || until <= clock())
    return freeProfile("SQLITE_PAID_OPT_IN_INACTIVE");
  if (!env.CLOUDFLARE_API_TOKEN)
    return freeProfile("CLOUDFLARE_ANALYTICS_TOKEN_UNAVAILABLE");
  let response;
  try {
    response = await json(
      request,
      `https://api.cloudflare.com/client/v4/accounts/${cloudflareAccount(env)}/subscriptions?per_page=50`,
      { headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` } },
      "CLOUDFLARE_SUBSCRIPTIONS",
      10_000,
    );
  } catch (error) {
    return freeProfile(error.message);
  }
  const list = response?.result;
  const total = response?.result_info?.total_count;
  if (
    response?.success !== true ||
    !Array.isArray(list) ||
    (total == null ? list.length >= 50 : total !== list.length)
  )
    return freeProfile("CLOUDFLARE_SUBSCRIPTIONS_INVALID");

  const now = clock();
  const active = [];
  for (const subscription of list) {
    const id = subscription?.rate_plan?.id;
    const state = subscription?.state;
    if (
      typeof id !== "string" ||
      id.toUpperCase() !== "WORKERS_PAID" ||
      typeof state !== "string" ||
      !["paid", "provisioned"].includes(state.toLowerCase())
    )
      continue;
    const end = subscription.current_period_end;
    const expires = end == null ? until : Date.parse(end);
    if (!Number.isFinite(expires))
      return freeProfile("CLOUDFLARE_SUBSCRIPTIONS_INVALID");
    if (expires > now) active.push(expires);
  }
  if (active.length !== 1)
    return freeProfile("SQLITE_PAID_SUBSCRIPTION_UNVERIFIED");
  return {
    name: "paid",
    limits: paidLimits,
    maxBatches: maxPaidBatches,
    expires: Math.min(until, active[0]),
  };
}

function accountAnalytics(report, accountId) {
  const accounts = report?.data?.viewer?.accounts;
  const account = accounts?.[0];
  if (
    (report?.errors !== null &&
      report?.errors !== undefined &&
      (!Array.isArray(report.errors) || report.errors.length)) ||
    !Array.isArray(accounts) ||
    accounts.length !== 1 ||
    account?.accountTag !== accountId
  )
    throw new Error("CLOUDFLARE_ANALYTICS_INVALID_ACCOUNT");
  return account;
}

function r2Quota({ storage, operations }, corpusBucket) {
  if (
    !Array.isArray(storage) ||
    !Array.isArray(operations) ||
    !storage.length ||
    storage.length >= 100 ||
    operations.length !== 1 ||
    !whole(operations[0]?.sum?.requests)
  )
    throw new Error("R2_ANALYTICS_INVALID");
  const peaks = new Map();
  for (const point of storage) {
    const bucket = point?.dimensions?.bucketName;
    const size = point?.max;
    if (
      typeof bucket !== "string" ||
      !bucket ||
      peaks.has(bucket) ||
      !whole(size?.payloadSize) ||
      !whole(size?.metadataSize)
    )
      throw new Error("R2_ANALYTICS_INVALID_STORAGE");
    peaks.set(bucket, size.payloadSize + size.metadataSize);
  }
  if (!peaks.has(corpusBucket)) throw new Error("R2_CORPUS_BUCKET_NOT_VISIBLE");
  // Sum each bucket's peak and account for the entire corpus allocation.
  // Treat every observed request as Class A for this additional account guard.
  const r2Storage = [...peaks.values()].reduce((sum, size) => sum + size, 0);
  const r2Projection =
    r2Storage + Math.max(0, corpusBytesLimit - peaks.get(corpusBucket));
  const r2Requests = operations[0].sum.requests;
  const usage = { r2Storage, r2Projection, r2Requests };
  if (r2Projection >= r2Limits.bytes || r2Requests + 1_000 >= r2Limits.requests)
    return { reason: "R2_ACCOUNT_NEAR_LIMIT", usage };
  return { usage };
}

function sqliteQuota(account, start, end, limits) {
  if (
    !Array.isArray(account.totals) ||
    !Array.isArray(account.latest) ||
    account.totals.length > 1 ||
    account.latest.length > 4
  )
    throw new Error("SQLITE_ANALYTICS_INVALID");
  const total = account.totals[0]?.sum;
  if (
    !account.latest.length &&
    (!account.totals.length ||
      (total?.rowsRead === 0 && total?.rowsWritten === 0))
  )
    return { reason: "SQLITE_TELEMETRY_QUIET" };
  if (!validSum(total) || !account.latest.length)
    throw new Error("SQLITE_ANALYTICS_INVALID_TOTAL");
  let previous = end;
  for (const point of account.latest) {
    const date = point?.dimensions?.datetimeMinute;
    const time = Date.parse(date);
    if (
      !Number.isFinite(time) ||
      date !== utc(time) ||
      time % minute ||
      time < start ||
      time >= previous ||
      !validSum(point?.sum) ||
      point.sum.rowsRead > total.rowsRead ||
      point.sum.rowsWritten > total.rowsWritten
    )
      throw new Error("SQLITE_ANALYTICS_INVALID_MINUTE");
    previous = time;
  }
  const latest = account.latest[0].dimensions.datetimeMinute;
  const lag = (end - Date.parse(latest)) / minute;
  const usage = { ...total, latest };
  if (
    total.rowsRead >= limits.rowsRead ||
    total.rowsWritten >= limits.rowsWritten
  )
    return { reason: "SQLITE_QUOTA_NEAR_LIMIT", usage };
  if (lag > 90) return { reason: "SQLITE_TELEMETRY_STALE", usage };
  // Sparse buckets are valid. Project a short burst without extrapolating
  // old activity throughout a quiet interval.
  const unseen = Math.max(3, Math.min(5, lag + 1));
  const projected = (field) =>
    total[field] +
    reserve[field] +
    unseen * Math.max(...account.latest.map((point) => point.sum[field]));
  if (
    projected("rowsRead") >= limits.rowsRead ||
    projected("rowsWritten") >= limits.rowsWritten
  )
    return { reason: "SQLITE_QUOTA_NEAR_LIMIT", usage };
  return { usage };
}

async function oidc(env, request) {
  const url = URL.parse(env.ACTIONS_ID_TOKEN_REQUEST_URL || "");
  const token = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (
    !url ||
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    !url.hostname.endsWith(".actions.githubusercontent.com") ||
    !token
  )
    throw new Error("GITHUB_OIDC_UNAVAILABLE");
  url.searchParams.set("audience", audience);
  const result = await json(
    request,
    url,
    {
      headers: { authorization: `Bearer ${token}` },
    },
    "GITHUB_OIDC",
  );
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(result?.value || ""))
    throw new Error("GITHUB_OIDC_INVALID_TOKEN");
  return result.value;
}

export async function migrateBatch({
  env = process.env,
  request = fetch,
  clock = Date.now,
  profile = freeProfile(),
  index = 1,
} = {}) {
  const time = clock();
  if (cooldown(time)) return pause("SQLITE_UTC_RESET_COOLDOWN");
  if (profile.name === "paid" && profile.expires <= time)
    return pause("SQLITE_PAID_WINDOW_ENDED");
  if (!env.CLOUDFLARE_API_TOKEN)
    throw new Error("CLOUDFLARE_ANALYTICS_TOKEN_UNAVAILABLE");
  const accountId = cloudflareAccount(env);
  const api = backendOrigin(env.CAHIER_BACKEND_URL);
  const corpusBucket = env.CORPUS_R2_BUCKET;
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(corpusBucket || ""))
    throw new Error("CORPUS_R2_BUCKET_REQUIRED");
  const start = utcDayStart(time);
  const end = Math.floor(time / minute) * minute;
  const report = await json(
    request,
    "https://api.cloudflare.com/client/v4/graphql",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        query,
        variables: {
          accountId,
          start: utc(start),
          now: utc(end),
          r2Start: utc(end - lookback),
        },
      }),
    },
    "CLOUDFLARE_ANALYTICS",
  );
  const account = accountAnalytics(report, accountId);
  const sqlite = sqliteQuota(account, start, end, profile.limits);
  const r2 = r2Quota(account, corpusBucket);
  const reason =
    sqlite.reason === "SQLITE_QUOTA_NEAR_LIMIT"
      ? sqlite.reason
      : r2.reason || sqlite.reason;
  const usage = { ...sqlite.usage, ...r2.usage };
  if (reason) {
    // A read-only health check produces a tiny SQLite sample for the next run
    // if the telemetry is otherwise quiet. Do not copy until that is visible.
    if (
      reason === "SQLITE_TELEMETRY_QUIET" ||
      reason === "SQLITE_TELEMETRY_STALE"
    )
      await json(request, `${api}/api/health`, {}, "WORKER_HEALTH");
    return pause(reason, usage);
  }
  const token = await oidc(env, request);
  const beforeCopy = clock();
  if (utcDayStart(beforeCopy) !== start || cooldown(beforeCopy))
    return pause("SQLITE_UTC_RESET_COOLDOWN", usage);
  if (profile.name === "paid" && profile.expires <= beforeCopy)
    return pause("SQLITE_PAID_WINDOW_ENDED", usage);
  const batch = await json(
    request,
    `${api}/api/ops/corpus-r2-batch`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "x-cahier-r2-batch": String(index),
      },
    },
    "WORKER_BATCH",
    150_000,
  );
  const auditing = ["verifying-published", "published-ready"].includes(
    batch?.status,
  );
  if (
    (!auditing &&
      !["copied", "exhausted", "duplicate", "paused"].includes(
        batch?.status,
      )) ||
    !whole(batch.copied) ||
    batch.copied > 25 ||
    (batch.status === "copied" && !batch.copied) ||
    !whole(batch.bytes) ||
    ((auditing || batch.status === "exhausted") && !whole(batch.verified)) ||
    (auditing &&
      (!whole(batch.downloads) ||
        batch.downloads > batch.verified ||
        (batch.status === "published-ready" &&
          batch.downloads !== batch.verified))) ||
    (batch.status === "paused" && !/^[A-Z0-9_]{1,80}$/.test(batch.reason || ""))
  )
    throw new Error("WORKER_BATCH_INVALID_RESULT");
  return {
    status: batch.status,
    copied: batch.copied,
    bytes: batch.bytes,
    verified:
      auditing || batch.status === "exhausted" ? batch.verified : undefined,
    downloads: auditing ? batch.downloads : undefined,
    reason: batch.status === "paused" ? batch.reason : undefined,
    usage,
  };
}

export async function migrate({
  env = process.env,
  request = fetch,
  clock = Date.now,
} = {}) {
  const started = clock();
  const profile = await migrationProfile(env, request, clock);
  let result;
  let copied = 0;
  let bytes = 0;
  let batchesWithCopies = 0;
  let usage;
  for (let index = 1; index <= profile.maxBatches; index++) {
    // Let an active transfer finish comfortably before the runner times out.
    if (index > 1 && clock() - started >= lastBatchStart) break;
    try {
      result = await migrateBatch({ env, request, clock, profile, index });
    } catch (error) {
      const reason =
        error instanceof Error && /^[A-Z0-9_]{1,80}$/.test(error.message)
          ? error.message
          : "MIGRATION_UNEXPECTED_ERROR";
      result = { status: "failed", reason };
    }
    copied += result.copied ?? 0;
    bytes += result.bytes ?? 0;
    if (result.copied > 0) batchesWithCopies++;
    usage = result.usage ?? usage;
    if (!["copied", "verifying-published"].includes(result.status)) break;
  }
  return {
    ...result,
    copied,
    bytes,
    batchesWithCopies,
    usage,
    profile: profile.name,
    profileReason: profile.reason,
    limits: profile.limits,
  };
}

function report(result, env) {
  const lines = [
    `État ${result.status}`,
    `Profil SQLite ${result.profile}`,
    `Lots avec des copies ${result.batchesWithCopies}`,
  ];
  if (result.profileReason)
    lines.push(`Motif du profil ${result.profileReason}`);
  if (result.copied !== undefined)
    lines.push(`Originaux copiés ${result.copied}`);
  if (result.reason) lines.push(`Motif ${result.reason}`);
  if (result.bytes !== undefined) lines.push(`Octets copiés ${result.bytes}`);
  if (result.verified !== undefined)
    lines.push(`Originaux vérifiés ${result.verified}`);
  if (result.downloads !== undefined)
    lines.push(`Originaux publiés testés en lecture R2 ${result.downloads}`);
  if (result.usage?.latest) {
    const { rowsRead, rowsWritten, latest } = result.usage;
    lines.push(
      `Lignes SQLite lues ${rowsRead} / ${result.limits.rowsRead}`,
      `Lignes SQLite écrites ${rowsWritten} / ${result.limits.rowsWritten}`,
      `Dernière minute Cloudflare ${latest}`,
    );
  }
  if (result.usage?.r2Storage !== undefined) {
    const { r2Storage, r2Projection, r2Requests } = result.usage;
    lines.push(
      `Pics de stockage R2 observés sur 31 jours ${r2Storage} octets`,
      `Stockage R2 avec la limite du corpus ${r2Projection} / ${r2Limits.bytes} octets`,
      `Requêtes R2 observées sur 31 jours ${r2Requests} / ${r2Limits.requests}`,
    );
  }
  console.log(lines.join("\n"));
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      `## Migration R2\n\n- ${lines.join("\n- ")}\n`,
    );
  if (env.GITHUB_OUTPUT)
    appendFileSync(
      env.GITHUB_OUTPUT,
      `status=${result.status}\nreason=${result.reason || ""}\n`,
    );
  if (result.status === "paused")
    console.log(`::warning title=Migration R2 en pause::${result.reason}`);
  if (result.status === "exhausted")
    console.log("::notice title=Migration R2 terminée::Inventaire vérifié");
  if (result.status === "published-ready")
    console.log(
      "::notice title=Lot publié vérifié::Validation du téléchargement et bascule du lot attendues",
    );
}

if (import.meta.main) {
  const result = await migrate();
  report(result, process.env);
  if (
    result.status === "failed" ||
    (result.status === "paused" &&
      ![
        "SQLITE_UTC_RESET_COOLDOWN",
        "SQLITE_TELEMETRY_QUIET",
        "SQLITE_PAID_WINDOW_ENDED",
        "CORPUS_R2_BATCH_COOLDOWN",
        "CORPUS_R2_PUBLISHED_CHANGED",
      ].includes(result.reason))
  )
    process.exitCode = 1;
}
