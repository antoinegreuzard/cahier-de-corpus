import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";
import {
  isReaderKey,
  READER_KEY_PREFIX,
  type ReaderGrant,
} from "../../shared/reader-access.ts";
import type { Role } from "../../shared/types.ts";
import {
  SESSION_COOKIE_NAME,
  sessionCookieNames,
  sessionCookieValues,
} from "../../shared/session-cookie.ts";
import { CorpusError } from "../corpus.ts";
import type { SqlDatabase, SqlExecutor } from "../portable-db/database.ts";
import { lockedSetting } from "./schema.ts";

const sessionSeconds = 8 * 60 * 60;
const failedLimit = 60;
const failedBucket = "portable-login";
const loginInput = z.object({ token: z.string().min(1).max(512) }).strict();
const grantInput = z
  .object({
    kind: z.literal("key"),
    label: z.string().trim().min(1).max(100),
  })
  .strict();

const digest = (value: string) => createHash("sha256").update(value).digest();
const hash = (value: string) => digest(value).toString("hex");

function response(
  data: unknown,
  status = 200,
  headers?: Record<string, string>,
) {
  return Response.json(data, {
    status,
    headers: {
      ...headers,
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function credentials(request: Request) {
  const maximum = 4096;
  const reader = request.body?.getReader();
  if (!reader) return;
  const data = new Uint8Array(maximum);
  let length = 0;
  try {
    if (Number(request.headers.get("content-length")) > maximum) return;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > maximum) return;
      data.set(value, length);
      length += value.byteLength;
    }
    const parsed = loginInput.safeParse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
          data.subarray(0, length),
        ),
      ),
    );
    if (parsed.success) return parsed.data.token;
  } catch {
    return;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export type PortableIdentity = {
  role: Role;
  /** The key behind the session: several people can share it. */
  principal: string;
  session: string | null;
};

type GrantRow = {
  id: string;
  label: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

function presentedGrant(row: GrantRow): ReaderGrant {
  return {
    id: row.id,
    kind: "key",
    label: row.label,
    email: null,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
}

export function createPortableAuth(
  db: SqlDatabase,
  options: {
    adminToken: string;
    readerToken: string;
    publicOrigin: string;
    previousNamespace?: string;
    clock?: () => Date;
  },
) {
  const {
    adminToken,
    readerToken,
    publicOrigin,
    previousNamespace,
    clock = () => new Date(),
  } = options;
  if (
    adminToken.length < 32 ||
    adminToken.length > 512 ||
    readerToken.length < 32 ||
    readerToken.length > 512 ||
    adminToken === readerToken
  )
    throw new Error("CAHIER_INVALID_ACCESS_KEYS");
  const origin = URL.parse(publicOrigin);
  if (
    !origin ||
    origin.origin !== publicOrigin ||
    !["http:", "https:"].includes(origin.protocol)
  )
    throw new Error("CAHIER_INVALID_PUBLIC_ORIGIN");
  const secure = origin.protocol === "https:" ? "; Secure" : "";
  const epoch = hash(JSON.stringify([adminToken, readerToken]));
  const admin = digest(adminToken);
  const reader = digest(readerToken);
  const cookieNames = sessionCookieNames(previousNamespace);
  const presentedSessions = (request: Request) =>
    sessionCookieValues(request.headers.get("cookie"), cookieNames).filter(
      (id) => /^[a-f0-9]{64}$/.test(id),
    );
  const startRate =
    db.dialect === "mariadb"
      ? "INSERT IGNORE INTO cahier_rate(bucket,hits,expires_at) VALUES (?,0,?)"
      : "INSERT INTO cahier_rate(bucket,hits,expires_at) VALUES (?,0,?) ON CONFLICT(bucket) DO NOTHING";

  function cookie(id: string, age: number, name = SESSION_COOKIE_NAME) {
    return `${name}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure}`;
  }

  function mutationAllowed(request: Request) {
    const source = request.headers.get("origin");
    const site = request.headers.get("sec-fetch-site");
    if (site === "cross-site") return false;
    return source === null ? site !== "same-site" : source === publicOrigin;
  }

  async function identity(request: Request): Promise<PortableIdentity | null> {
    const authorization = request.headers.get("authorization");
    const bearer =
      authorization && /^Bearer ([^\r\n]{1,512})$/i.exec(authorization);
    if (bearer && timingSafeEqual(digest(bearer[1]), admin))
      return { role: "admin", principal: "admin", session: null };
    const [session] = presentedSessions(request);
    if (!session) return null;
    const id = hash(session);
    const row = (
      await db.query<{ role: string; grant_id: string | null }>(
        `SELECT s.role,s.grant_id FROM cahier_sessions s LEFT JOIN cahier_grants g ON s.grant_id=g.id
        WHERE s.id=? AND s.credential_epoch=? AND s.expires_at>?
        AND (s.grant_id IS NULL OR (s.role='reader' AND g.id IS NOT NULL AND g.revoked_at IS NULL))`,
        [id, epoch, clock().toISOString()],
      )
    )[0];
    if (row?.role !== "admin" && row?.role !== "reader") return null;
    return {
      role: row.role,
      principal: row.grant_id ? `grant:${row.grant_id}` : row.role,
      session: id,
    };
  }

  async function role(request: Request): Promise<Role | null> {
    return (await identity(request))?.role ?? null;
  }

  async function issue(
    tx: SqlExecutor,
    request: Request,
    clockTime: Date,
    sessionRole: Role,
    grantId: string | null = null,
  ) {
    for (const previous of presentedSessions(request))
      await tx.execute("DELETE FROM cahier_sessions WHERE id=?", [
        hash(previous),
      ]);
    await tx.execute(
      "DELETE FROM cahier_sessions WHERE expires_at<=? OR credential_epoch<>?",
      [clockTime.toISOString(), epoch],
    );
    const value = randomBytes(32).toString("hex");
    await tx.execute(
      "INSERT INTO cahier_sessions(id,role,expires_at,credential_epoch,grant_id) VALUES (?,?,?,?,?)",
      [
        hash(value),
        sessionRole,
        new Date(clockTime.getTime() + sessionSeconds * 1000).toISOString(),
        epoch,
        grantId,
      ],
    );
    return response({ authenticated: true }, 200, {
      "Set-Cookie": cookie(value, sessionSeconds),
    });
  }

  async function login(request: Request, adminOnly: boolean) {
    if (!mutationAllowed(request))
      return response({ error: "Origine refusée." }, 403);
    const value = await credentials(request);
    const now = clock();
    const at = now.toISOString();
    if (value) {
      const identity = digest(value);
      if (timingSafeEqual(identity, admin))
        return db.transaction((tx) => issue(tx, request, now, "admin"));
      if (!adminOnly && timingSafeEqual(identity, reader))
        return db.transaction((tx) => issue(tx, request, now, "reader"));
    }
    if (!adminOnly && isReaderKey(value)) {
      const keyHash = hash(value);
      const activeGrant =
        "SELECT id FROM cahier_grants WHERE key_hash=? AND revoked_at IS NULL";
      // Keep inactive keys out of a write transaction when login is throttled.
      if ((await db.query(activeGrant, [keyHash])).length) {
        const session = await db.transaction(async (tx) => {
          await tx.execute(
            "UPDATE cahier_grants SET last_used_at=? WHERE key_hash=? AND revoked_at IS NULL",
            [at, keyHash],
          );
          // Recheck after locking the grant in case it was revoked after the lookup.
          const [grant] = await tx.query<{ id: string }>(activeGrant, [
            keyHash,
          ]);
          if (grant) return issue(tx, request, now, "reader", grant.id);
        });
        if (session) return session;
      }
    }
    const active = (
      await db.query<{ hits: number }>(
        "SELECT hits FROM cahier_rate WHERE bucket=? AND expires_at>?",
        [failedBucket, at],
      )
    )[0];
    const limited = () =>
      response(
        { error: "Trop de tentatives. Réessayez dans une minute." },
        429,
        { "Retry-After": "60" },
      );
    if (active && Number(active.hits) >= failedLimit) return limited();
    const expires = new Date(now.getTime() + 60_000).toISOString();
    const recorded = await db.transaction(async (tx) => {
      await tx.execute(startRate, [failedBucket, at]);
      return tx.execute(
        `UPDATE cahier_rate
        SET hits=CASE WHEN expires_at<=? THEN 1 ELSE hits+1 END,
            expires_at=CASE WHEN expires_at<=? THEN ? ELSE expires_at END
        WHERE bucket=? AND (expires_at<=? OR hits<?)`,
        [at, at, expires, failedBucket, at, failedLimit],
      );
    });
    return recorded.changes
      ? response({ error: "Clé incorrecte." }, 401)
      : limited();
  }

  async function logout(request: Request) {
    if (!mutationAllowed(request))
      return response({ error: "Origine refusée." }, 403);
    for (const session of presentedSessions(request))
      await db.execute("DELETE FROM cahier_sessions WHERE id=?", [
        hash(session),
      ]);
    const result = response({ authenticated: false });
    for (const name of cookieNames)
      result.headers.append("Set-Cookie", cookie("", 0, name));
    return result;
  }

  async function readers() {
    const rows = await db.query<GrantRow>(
      `SELECT id,label,created_at,last_used_at,revoked_at FROM cahier_grants
      ORDER BY CASE WHEN revoked_at IS NULL THEN 0 ELSE 1 END, created_at DESC, id LIMIT 200`,
    );
    return {
      grants: rows.map(presentedGrant),
      googleAvailable: false as const,
    };
  }

  async function grant(body: unknown) {
    const parsed = grantInput.safeParse(body);
    if (!parsed.success)
      throw new CorpusError("Indiquez un nom de clé (100 caractères maximum).");
    const created = {
      id: randomUUID(),
      label: parsed.data.label,
      created_at: clock().toISOString(),
      last_used_at: null,
      revoked_at: null,
    };
    const key = `${READER_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
    await db.transaction(async (tx) => {
      await lockedSetting(tx, "schemaVersion");
      const active = (
        await tx.query<{ count: number }>(
          "SELECT COUNT(*) AS count FROM cahier_grants WHERE revoked_at IS NULL",
        )
      )[0];
      if (Number(active.count) >= 100)
        throw new CorpusError(
          "La limite de 100 accès lecteurs actifs est atteinte.",
        );
      await tx.execute(
        "INSERT INTO cahier_grants(id,label,key_hash,created_at) VALUES (?,?,?,?)",
        [created.id, created.label, hash(key), created.created_at],
      );
    });
    return { grant: presentedGrant(created), key };
  }

  async function revoke(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) return;
    await db.transaction(async (tx) => {
      await tx.execute(
        "UPDATE cahier_grants SET revoked_at=COALESCE(revoked_at,?) WHERE id=?",
        [clock().toISOString(), id],
      );
      await tx.execute("DELETE FROM cahier_sessions WHERE grant_id=?", [id]);
    });
  }

  return {
    identity,
    role,
    login,
    logout,
    readers,
    grant,
    revoke,
    mutationAllowed,
  };
}
