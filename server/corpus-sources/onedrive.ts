import { z } from "zod";
import { safeCorpusPath } from "../corpus.ts";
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

const graph = "https://graph.microsoft.com";
export const oneDriveReadScopes =
  "https://graph.microsoft.com/Files.Read offline_access";

export function oneDriveAuthority(tenant: string) {
  requireSource(
    /^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(tenant),
    "CORPUS_SOURCE_INVALID_ONEDRIVE_TENANT",
  );
  return `https://login.microsoftonline.com/${tenant}/oauth2/v2.0`;
}

export async function exchangeOneDriveToken(
  tenant: string,
  body: URLSearchParams,
  fetcher = fetch,
) {
  return sourceJson(
    await sourceRequest(fetcher, oneDriveAuthority(tenant) + "/token", {
      method: "POST",
      body,
    }),
    accessTokenSchema,
  );
}

const fields =
  "id,name,size,lastModifiedDateTime,eTag,cTag,folder,file,remoteItem,deleted";
const itemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  size: z.number().int().nonnegative().optional(),
  lastModifiedDateTime: z.iso.datetime({ offset: true }).optional(),
  eTag: z.string().min(1).optional(),
  cTag: z.string().min(1).optional(),
  folder: z.object({}).optional(),
  file: z.object({ mimeType: z.string().min(1).optional() }).optional(),
  remoteItem: z.object({}).optional(),
  deleted: z.object({}).optional(),
});
const graphPage = z.object({
  value: z.array(itemSchema),
  "@odata.nextLink": z.string().min(1).optional(),
});

export type OneDriveTokenState = {
  load(): Promise<string>;
  save(token: string, previous: string): Promise<void>;
};

export function oneDriveTokenProvider(options: {
  clientId: string;
  loadClientSecret: () => Promise<string>;
  state: OneDriveTokenState;
  tenant?: string;
  fetcher?: typeof fetch;
}) {
  const {
    clientId,
    loadClientSecret,
    state,
    tenant = "common",
    fetcher = fetch,
  } = options;
  oneDriveAuthority(tenant);
  return cachedAccessToken(async () => {
    let clientSecret: string;
    let refreshToken: string;
    try {
      [clientSecret, refreshToken] = await Promise.all([
        loadClientSecret(),
        state.load(),
      ]);
    } catch (error) {
      if (error instanceof CorpusSourceError) throw error;
      throw new CorpusSourceError("CORPUS_SOURCE_AUTH_FAILED");
    }
    requireSource(clientSecret && refreshToken, "CORPUS_SOURCE_AUTH_FAILED");
    const token = await exchangeOneDriveToken(
      tenant,
      new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
        scope: oneDriveReadScopes,
      }),
      fetcher,
    );
    await state.save(token.refresh_token ?? refreshToken, refreshToken);
    return token;
  });
}

function oneDriveEntry(
  file: z.infer<typeof itemSchema>,
  path: string,
): CorpusSourceEntry {
  requireSource(
    file.file && file.size !== undefined && !file.deleted && !file.remoteItem,
    "CORPUS_SOURCE_ONEDRIVE_FILE_UNAVAILABLE",
  );
  return {
    id: file.id,
    path: path + file.name,
    revision: file.cTag ?? file.eTag ?? null,
    modifiedAt: file.lastModifiedDateTime ?? null,
    mime: file.file.mimeType ?? null,
    bytes: file.size,
  };
}

function checkedUrl(raw: string, code: string) {
  try {
    return new URL(raw);
  } catch {
    throw new CorpusSourceError(code);
  }
}

export function oneDriveSource(options: {
  driveId: string;
  folderId: string;
  accessToken: () => Promise<string>;
  fetcher?: typeof fetch;
}): CorpusSource {
  const { driveId, folderId, accessToken, fetcher = fetch } = options;
  requireSource(
    driveId &&
      folderId &&
      !/^\.{1,2}$/.test(driveId) &&
      !/^\.{1,2}$/.test(folderId),
    "CORPUS_SOURCE_INVALID_ONEDRIVE_FOLDER",
  );
  function itemUrl(id: string) {
    requireSource(
      id && !/^\.{1,2}$/.test(id),
      "CORPUS_SOURCE_INVALID_ONEDRIVE_FOLDER",
    );
    return new URL(
      `/v1.0/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(id)}`,
      graph,
    );
  }
  async function request(url: URL, timeout?: number) {
    return sourceRequest(
      fetcher,
      url,
      { headers: { Authorization: `Bearer ${await accessToken()}` } },
      timeout,
    );
  }
  async function item(id: string, timeout?: number) {
    const url = itemUrl(id);
    url.searchParams.set("$select", fields);
    return sourceJson(await request(url, timeout), itemSchema);
  }
  const pagedInventory: PagedInventory = {
    async root() {
      const root = await item(folderId, 60_000);
      requireSource(
        root.id === folderId &&
          root.folder &&
          !root.remoteItem &&
          !root.deleted,
        "CORPUS_SOURCE_INVALID_ONEDRIVE_FOLDER",
      );
      return { id: folderId, path: "" };
    },
    async page(folder, cursor) {
      const children = itemUrl(folder.id);
      children.pathname += "/children";
      children.searchParams.set("$select", fields);
      children.searchParams.set("$top", "100");
      const url = cursor
        ? checkedUrl(cursor, "CORPUS_SOURCE_INVALID_PAGINATION")
        : children;
      requireSource(
        url.origin === graph &&
          url.pathname === children.pathname &&
          !url.username &&
          !url.password &&
          !url.hash,
        "CORPUS_SOURCE_INVALID_PAGINATION",
      );
      const page = await folderPageJson(
        await request(url, 60_000),
        graphPage,
        cursor,
      );
      const entries: CorpusSourceEntry[] = [];
      const folders = [];
      for (const file of page.value) {
        if (file.remoteItem || file.deleted) continue;
        const path = folder.path + file.name;
        requireSource(
          !file.name.includes("/") && safeCorpusPath(path),
          "CORPUS_SOURCE_INVALID_PATH",
        );
        if (file.folder) folders.push({ id: file.id, path: path + "/" });
        else entries.push(oneDriveEntry(file, folder.path));
      }
      return { entries, folders, next: page["@odata.nextLink"] };
    },
  };
  return {
    kind: "onedrive",
    identity: JSON.stringify([driveId, folderId]),
    pagedInventory,
    inventory: () => collectFolderInventory(pagedInventory),
    async open(entry) {
      const directory = entry.path.slice(0, entry.path.lastIndexOf("/") + 1);
      const current = oneDriveEntry(await item(entry.id), directory);
      requireSource(sameSourceEntry(current, entry), "CORPUS_SOURCE_CHANGED");
      const url = itemUrl(entry.id);
      url.pathname += "/content";
      const response = await request(url);
      if (response.status !== 302) return sourceBody(response);
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      const download = checkedUrl(
        location ?? "",
        "CORPUS_SOURCE_INVALID_DOWNLOAD",
      );
      requireSource(
        download.protocol === "https:" &&
          !download.username &&
          !download.password &&
          !download.port &&
          !download.hash &&
          !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(download.hostname) &&
          !download.hostname.startsWith("[") &&
          !download.hostname.endsWith(".localhost") &&
          download.hostname.includes("."),
        "CORPUS_SOURCE_INVALID_DOWNLOAD",
      );
      return sourceBody(await sourceRequest(fetcher, download));
    },
  };
}
