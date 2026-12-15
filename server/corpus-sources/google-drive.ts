import { z } from "zod";
import { safeCorpusPath } from "../corpus.ts";
import { base64url, decodeBase64 } from "./crypto.ts";
import {
  accessTokenSchema,
  cachedAccessToken,
  collectFolderInventory,
  CorpusSourceError,
  folderPageJson,
  requireSource,
  sameSourceEntry,
  sourceBody,
  sourceJson,
  sourceRequest,
  type CorpusSource,
  type CorpusSourceEntry,
  type PagedInventory,
} from "./source.ts";

const driveEndpoint = "https://www.googleapis.com/drive/v3/files";
const tokenEndpoint = "https://oauth2.googleapis.com/token";
const folderMime = "application/vnd.google-apps.folder";
const shortcutMime = "application/vnd.google-apps.shortcut";
const fields =
  "id,name,mimeType,size,version,modifiedTime,trashed,capabilities(canDownload)";
const exports = new Map([
  [
    "application/vnd.google-apps.document",
    {
      extension: ".docx",
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    },
  ],
  [
    "application/vnd.google-apps.spreadsheet",
    {
      extension: ".xlsx",
      mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    },
  ],
  [
    "application/vnd.google-apps.presentation",
    {
      extension: ".pptx",
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    },
  ],
]);
const driveItem = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().min(1),
  mimeType: z.string().min(1),
  size: z.string().regex(/^\d+$/).optional(),
  version: z.string().min(1).optional(),
  modifiedTime: z.iso.datetime({ offset: true }).optional(),
  trashed: z.boolean().optional(),
  capabilities: z.object({ canDownload: z.boolean() }).optional(),
});
const drivePage = z.object({
  files: z.array(driveItem),
  nextPageToken: z.string().min(1).optional(),
  incompleteSearch: z.boolean().optional(),
});
const serviceAccount = z.object({
  client_email: z.email(),
  private_key: z.string().min(1),
});

export function googleServiceAccountToken(
  loadCredentials: () => Promise<string>,
  fetcher = fetch,
) {
  return cachedAccessToken(async () => {
    let assertion: string;
    try {
      const { client_email, private_key } = serviceAccount.parse(
        JSON.parse(await loadCredentials()),
      );
      const issuedAt = Math.floor(Date.now() / 1000);
      const encoder = new TextEncoder();
      const header = base64url(
        encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })),
      );
      const payload = base64url(
        encoder.encode(
          JSON.stringify({
            iss: client_email,
            scope: "https://www.googleapis.com/auth/drive.readonly",
            aud: tokenEndpoint,
            iat: issuedAt,
            exp: issuedAt + 3600,
          }),
        ),
      );
      const message = `${header}.${payload}`;
      const pem =
        /^-----BEGIN PRIVATE KEY-----\s+([A-Za-z0-9+/=\s]+)-----END PRIVATE KEY-----$/.exec(
          private_key.trim(),
        );
      requireSource(pem, "CORPUS_SOURCE_AUTH_FAILED");
      const algorithm = "RSASSA-PKCS1-v1_5";
      const key = await crypto.subtle.importKey(
        "pkcs8",
        decodeBase64(pem[1].replace(/\s/g, "")),
        { name: algorithm, hash: "SHA-256" },
        false,
        ["sign"],
      );
      const signature = await crypto.subtle.sign(
        algorithm,
        key,
        encoder.encode(message),
      );
      assertion = `${message}.${base64url(new Uint8Array(signature))}`;
    } catch {
      throw new CorpusSourceError("CORPUS_SOURCE_AUTH_FAILED");
    }
    return sourceJson(
      await sourceRequest(fetcher, tokenEndpoint, {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion,
        }),
      }),
      accessTokenSchema,
    );
  });
}

function googleEntry(file: z.infer<typeof driveItem>, folder: string) {
  requireSource(
    !file.name.includes("/") && safeCorpusPath(folder + file.name),
    "CORPUS_SOURCE_INVALID_PATH",
  );
  const exported = exports.get(file.mimeType);
  requireSource(
    !file.mimeType.startsWith("application/vnd.google-apps.") || exported,
    "CORPUS_SOURCE_UNSUPPORTED_GOOGLE_DOCUMENT",
  );
  requireSource(
    file.capabilities?.canDownload !== false && (exported || file.size),
    "CORPUS_SOURCE_GOOGLE_DOWNLOAD_UNAVAILABLE",
  );
  return {
    id: file.id,
    path: folder + file.name + (exported?.extension ?? ""),
    revision: file.version ?? null,
    modifiedAt: file.modifiedTime ?? null,
    mime: exported?.mime ?? file.mimeType,
    bytes: exported ? null : Number(file.size),
  };
}

export function googleDriveSource(options: {
  folderId: string;
  driveId?: string;
  accessToken: () => Promise<string>;
  fetcher?: typeof fetch;
}): CorpusSource {
  const { folderId, driveId, accessToken, fetcher = fetch } = options;
  requireSource(
    /^[A-Za-z0-9_-]+$/.test(folderId) &&
      (!driveId || /^[A-Za-z0-9_-]+$/.test(driveId)),
    "CORPUS_SOURCE_INVALID_GOOGLE_FOLDER",
  );

  async function request(url: URL, timeout?: number) {
    return sourceRequest(
      fetcher,
      url,
      { headers: { Authorization: `Bearer ${await accessToken()}` } },
      timeout,
    );
  }
  async function item(id: string, timeout?: number) {
    const url = new URL(driveEndpoint + "/" + encodeURIComponent(id));
    url.searchParams.set("fields", fields);
    url.searchParams.set("supportsAllDrives", "true");
    return sourceJson(await request(url, timeout), driveItem);
  }

  const pagedInventory: PagedInventory = {
    async root() {
      const root = await item(folderId, 60_000);
      requireSource(
        root.id === folderId && root.mimeType === folderMime && !root.trashed,
        "CORPUS_SOURCE_INVALID_GOOGLE_FOLDER",
      );
      return { id: folderId, path: "" };
    },
    async page(folder, cursor) {
      const url = new URL(driveEndpoint);
      url.searchParams.set("q", `'${folder.id}' in parents and trashed=false`);
      url.searchParams.set(
        "fields",
        `nextPageToken,incompleteSearch,files(${fields})`,
      );
      url.searchParams.set("supportsAllDrives", "true");
      url.searchParams.set("pageSize", "100");
      if (driveId) {
        url.searchParams.set("corpora", "drive");
        url.searchParams.set("driveId", driveId);
        url.searchParams.set("includeItemsFromAllDrives", "true");
      }
      if (cursor) url.searchParams.set("pageToken", cursor);
      const page = await folderPageJson(
        await request(url, 60_000),
        drivePage,
        cursor,
      );
      requireSource(
        !page.incompleteSearch,
        "CORPUS_SOURCE_INCOMPLETE_INVENTORY",
      );
      const entries: CorpusSourceEntry[] = [];
      const folders = [];
      for (const file of page.files) {
        if (file.trashed || file.mimeType === shortcutMime) continue;
        const path = folder.path + file.name;
        requireSource(
          !file.name.includes("/") && safeCorpusPath(path),
          "CORPUS_SOURCE_INVALID_PATH",
        );
        if (file.mimeType === folderMime)
          folders.push({ id: file.id, path: path + "/" });
        else entries.push(googleEntry(file, folder.path));
      }
      return { entries, folders, next: page.nextPageToken };
    },
  };
  return {
    kind: "google-drive",
    identity: JSON.stringify([driveId, folderId]),
    pagedInventory,
    inventory: () => collectFolderInventory(pagedInventory),
    async open(entry) {
      const current = await item(entry.id);
      const directory = entry.path.slice(0, entry.path.lastIndexOf("/") + 1);
      requireSource(
        !current.trashed &&
          sameSourceEntry(googleEntry(current, directory), entry),
        "CORPUS_SOURCE_CHANGED",
      );
      const url = new URL(driveEndpoint + "/" + encodeURIComponent(entry.id));
      if (entry.bytes === null) {
        url.pathname += "/export";
        requireSource(entry.mime, "CORPUS_SOURCE_UNSUPPORTED_GOOGLE_DOCUMENT");
        url.searchParams.set("mimeType", entry.mime);
      } else {
        url.searchParams.set("alt", "media");
        url.searchParams.set("supportsAllDrives", "true");
      }
      return sourceBody(await request(url));
    },
  };
}
