import { validateRecord } from "../../server/archive.ts";
import { sourceKey, SyncError, type LibraryScope } from "./scope.ts";
import { sha256, validateState } from "./core.ts";
import type {
  Backend,
  BackendState,
  ImportRecord,
  StoredRevision,
} from "./core.ts";

type SqlResult = {
  columns: string[];
  rows: unknown[][];
  meta: { rows_written: number };
};
type Row = Record<string, unknown>;

export function createBackend({
  adminToken,
  cloudflareToken,
  backendUrl,
  accountId,
  namespaceId,
  objectId,
  scope,
  request = fetch,
}: {
  adminToken: string;
  cloudflareToken: string;
  backendUrl: string;
  accountId: string;
  namespaceId: string;
  objectId: string;
  scope: LibraryScope;
  request?: typeof fetch;
}): Backend & { overview(): Promise<unknown> } {
  if (
    adminToken.length < 32 ||
    !cloudflareToken ||
    /[\r\n]/.test(adminToken + cloudflareToken)
  )
    throw new SyncError("SECURE_CREDENTIALS_UNAVAILABLE");

  const address = URL.parse(backendUrl);
  if (
    !address ||
    address.protocol !== "https:" ||
    address.origin !== backendUrl
  )
    throw new SyncError("INVALID_LIBRARY_BACKEND_URL");
  if (
    !/^[a-f0-9]{32}$/.test(accountId) ||
    !/^[a-f0-9]{32}$/.test(namespaceId) ||
    !/^[a-f0-9]{64}$/.test(objectId)
  )
    throw new SyncError("INVALID_LIBRARY_STORAGE_IDENTITY");
  const queryUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/durable_objects/namespaces/${namespaceId}/query/v2`;

  async function json(url: string, method: "GET" | "POST", body?: unknown) {
    const isBackend = url.startsWith(backendUrl + "/api/");
    if (!isBackend && url !== queryUrl)
      throw new SyncError("UNEXPECTED_DESTINATION");
    let response: Response;
    try {
      response = await request(url, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(45000),
        headers: {
          authorization: `Bearer ${isBackend ? adminToken : cloudflareToken}`,
          accept: "application/json",
          "content-type": "application/json",
          "user-agent":
            method === "GET" || !isBackend
              ? "CahierDeCorpus-ImportReview/1.0 (read-only)"
              : "CahierDeCorpus-LibrarySync/1.0 (authorized import)",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new SyncError("NETWORK_RESULT_UNCERTAIN");
    }
    // Never propagate response bodies, URLs or upstream exceptions into logs.
    if (!response.ok)
      throw new SyncError(
        `${isBackend ? "BACKEND" : "CLOUDFLARE"}_HTTP_${response.status}`,
      );
    try {
      return await response.json();
    } catch {
      throw new SyncError("INVALID_SERVER_RESPONSE");
    }
  }

  return {
    async inspect() {
      const access = await json(backendUrl + "/api/access", "GET");
      if (access.role !== "admin" || access.allowed !== true)
        throw new SyncError("ADMIN_ACCESS_REQUIRED");
      const keys = scope.map((s) => sourceKey(s.libraryId));
      const query = await json(queryUrl, "POST", {
        durable_object_id: objectId,
        queries: [
          {
            sql: "SELECT d.id AS document_id,d.source_key,r.id AS revision_id,r.version,r.title,r.category,r.status,r.source_date,r.source_url,r.origin,r.filename,r.hash,r.publication_id,r.source_revision,hex(r.blob) AS legacy_hex FROM documents d JOIN revisions r ON r.document_id=d.id ORDER BY r.id",
          },
          {
            sql: "SELECT c.revision_id,c.position,hex(c.data) AS data_hex FROM revision_chunks c JOIN revisions r ON r.id=c.revision_id JOIN documents d ON d.id=r.document_id WHERE d.source_key IN (?,?,?,?) ORDER BY c.revision_id,c.position",
            params: keys,
          },
        ],
      });
      const payload = query.result ?? query;
      if (
        query.success === false ||
        payload.error ||
        !Array.isArray(payload.results) ||
        payload.results.length !== 2
      )
        throw new SyncError("STORAGE_INSPECTION_FAILED");
      const results = payload.results as SqlResult[];
      if (results.some((r) => r.meta.rows_written !== 0))
        throw new SyncError("UNEXPECTED_STORAGE_WRITE");
      const [metadata, chunks] = results.map((result) =>
        result.rows.map(
          (row) =>
            Object.fromEntries(
              result.columns.map((column, i) => [column, row[i]]),
            ) as Row,
        ),
      );
      const state: BackendState = {
        identities: metadata.map((r) => ({
          sourceKey: String(r.source_key),
          filename: String(r.filename),
          sourceUrl: r.source_url as string | null,
        })),
        revisions: [],
      };
      for (const r of metadata.filter((r) =>
        keys.includes(String(r.source_key)),
      )) {
        const parts = chunks.filter((c) => c.revision_id === r.revision_id);
        if (
          parts.some((c, i) => c.position !== i) ||
          (parts.length && r.legacy_hex !== "")
        )
          throw new SyncError("STORED_CHUNKS_INVALID");
        const hex = parts.length
          ? parts.map((c) => c.data_hex).join("")
          : r.legacy_hex;
        if (typeof hex !== "string" || !/^(?:[a-fA-F0-9]{2})*$/.test(hex))
          throw new SyncError("STORED_BYTES_INVALID");
        const bytes = Buffer.from(hex, "hex");
        const record: ImportRecord = {
          sourceKey: String(r.source_key),
          filename: String(r.filename),
          title: String(r.title),
          category: String(r.category),
          status: String(r.status),
          sourceUrl: String(r.source_url),
          origin: String(r.origin),
          sourceDate: r.source_date as string | null,
          sourceRevision: r.source_revision as string | null,
          dataBase64: bytes.toString("base64"),
        };
        const validated = validateRecord(record);
        if (!validated.matchesHash(String(r.hash)))
          throw new SyncError("STORED_INTEGRITY_MISMATCH");
        const { dataBase64: _data, ...meta } = record;
        const revision: StoredRevision = {
          ...meta,
          documentId: String(r.document_id),
          version: Number(r.version),
          fileSha256: sha256(bytes),
          applicationHash: String(r.hash),
          bytes: bytes.length,
          publicationId: r.publication_id as string | null,
        };
        state.revisions.push(revision);
      }
      validateState(state, scope);
      return state;
    },
    async import(record) {
      if (!scope.some((s) => sourceKey(s.libraryId) === record.sourceKey))
        throw new SyncError("OUTSIDE_AUTHORIZED_SCOPE");
      return json(backendUrl + "/api/admin/import", "POST", {
        documents: [record],
        historical: true,
      });
    },
    async overview() {
      return json(backendUrl + "/api/overview", "GET");
    },
  };
}
