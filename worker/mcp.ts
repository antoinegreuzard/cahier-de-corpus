import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { downloadWorkFile } from "../server/work-file.ts";
import { TransferError } from "../server/library-transfer.ts";
import { transferFailure } from "../server/transfer-failure.ts";
import { SITE_NAME } from "../shared/branding.ts";
import { previousInstallationNamespace } from "../shared/installation-names.ts";
import { archive, type ConnectionIdentity } from "./connection.ts";
import {
  connectionOrigins,
  type ConnectionClient,
} from "./connection-clients.ts";
import {
  createUploadTicket,
  INVENTORY,
  UPLOAD_PATH,
  uploadInstructions,
  uploadLot,
} from "./upload-ticket.ts";

const CLAUDE_MCP_BODY_LIMIT = 2 * 1024 * 1024;
const CLAUDE_DIRECT_LOT_LIMIT = 500;

async function boundedRequestBody(request: Request, limit: number) {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > limit) return null;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) return null;
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function hasOversizedDirectLot(raw: unknown, toolNames: Set<string>) {
  const messages = Array.isArray(raw) ? raw : [raw];
  return messages.some((rawMessage) => {
    if (!rawMessage || typeof rawMessage !== "object") return false;
    const message = rawMessage as Record<string, unknown>;
    if (message.method !== "tools/call") return false;
    const params = message.params;
    if (!params || typeof params !== "object") return false;
    const call = params as Record<string, unknown>;
    if (typeof call.name !== "string" || !toolNames.has(call.name))
      return false;
    const args = call.arguments;
    if (!args || typeof args !== "object") return false;
    const lot = args as Record<string, unknown>;
    return [lot.files, lot.remove].some(
      (value) =>
        Array.isArray(value) && value.length > CLAUDE_DIRECT_LOT_LIMIT,
    );
  });
}

const fileSchema = z.object({
  download_url: z.string().max(16384),
  file_id: z.string().min(1).max(512),
  mime_type: z.string().optional(),
  file_name: z.string().optional(),
});
const receiptSchema = z.object({
  kind: z.literal("receipt"),
  proposalId: z.string(),
  completedAt: z.string(),
  updated: z.number(),
  unchanged: z.number(),
  published: z.literal(false),
  replayed: z.boolean(),
  notify: z.boolean(),
});
const identitySchema = {
  name: z.string(),
  libraryId: z.string(),
  siteVersion: z.number(),
  bytes: z.number(),
  sha256: z.string(),
};
const previewSchema = z.object({
  kind: z.literal("preview"),
  sourceEvidence: z.literal("work-export-manifest"),
  proposalId: z.string(),
  changes: z.number(),
  files: z.array(
    z.object({
      ...identitySchema,
      sourceRevision: z.string(),
      action: z.enum(["unchanged", "update"]),
    }),
  ),
});
const statusSchema = z.object({
  kind: z.literal("status"),
  lastTransfer: receiptSchema.nullable(),
  files: z.array(z.object({ ...identitySchema, pending: z.boolean() })),
});
export async function handleMcp(
  request: Request,
  env: Env & {
    CAHIER_PREVIOUS_NAMESPACE?: string;
    CAHIER_BACKEND_URL: string;
  },
  client: ConnectionClient,
  identity: ConnectionIdentity,
  scopes: string[] = ["cahier.sync"],
  siteName = SITE_NAME,
) {
  const origin = request.headers.get("origin");
  if (
    origin &&
    !connectionOrigins.some((allowed) => allowed === origin) &&
    origin !== env.PUBLIC_APP_ORIGIN
  )
    return new Response(null, { status: 403 });
  const previous = previousInstallationNamespace(env.CAHIER_PREVIOUS_NAMESPACE);
  if (client.app === "claude" && request.method === "POST") {
    const body = await boundedRequestBody(request, CLAUDE_MCP_BODY_LIMIT);
    if (!body) return new Response(null, { status: 413 });
    let message: unknown;
    try {
      message = JSON.parse(new TextDecoder().decode(body));
    } catch {
      // The transport retains its existing JSON-RPC parse error semantics.
    }
    const directLotTools = new Set([
      "cahier_files_begin",
      ...(previous ? [`${previous}_files_begin`] : []),
    ]);
    if (hasOversizedDirectLot(message, directLotTools))
      return new Response(null, { status: 413 });
    request = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body,
      signal: request.signal,
    });
  }
  const server = new McpServer({
    name: "cahier-de-corpus",
    title: siteName,
    version: "1.0.0",
  });
  const registerTool: McpServer["registerTool"] = (name, config, handler) => {
    if (previous && name.startsWith("cahier_"))
      server.registerTool(
        `${previous}_${name.slice("cahier_".length)}`,
        config,
        handler,
      );
    return server.registerTool(name, config, handler);
  };
  const annotations = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
  const securitySchemes = [{ type: "oauth2", scopes: ["cahier.sync"] }];
  const corpusSecurity = [
    { type: "oauth2", scopes: ["cahier.sync", "cahier.corpus"] },
  ];
  async function corpusCall(
    operation: string,
    args: Record<string, unknown>,
    complete = (result: Record<string, unknown>) => result,
  ) {
    if (!scopes.includes("cahier.corpus"))
      return {
        isError: true,
        content: [{ type: "text" as const, text: "CORPUS_SCOPE_REQUIRED" }],
        _meta: {
          "mcp/www_authenticate":
            'Bearer error="insufficient_scope", scope="cahier.sync cahier.corpus"',
        },
      };
    return run(z.record(z.string(), z.unknown()).transform(complete), () =>
      archive(env).corpusOperation(operation, args),
    );
  }
  // Claude has no equivalent of openai/fileParams: its tools return a
  // short-lived ticket used to send the bytes straight to the Worker.
  if (client.app === "claude") {
    registerTool(
      "cahier_files_list",
      {
        title: "Lister les fichiers du corpus",
        description:
          "Chemins, tailles et SHA-256 du dernier corpus reçu, publié ou en attente de publication. Pages de 500 fichiers : avancer offset jusqu’à total. À consulter avant un envoi pour reprendre les chemins existants et repérer ce qui a changé.",
        inputSchema: { offset: z.number().int().min(0).optional() },
        annotations,
        _meta: { securitySchemes: corpusSecurity },
      },
      (args) => corpusCall("upload-list", args),
    );
    registerTool(
      "cahier_files_begin",
      {
        title: "Préparer un envoi de fichiers",
        description:
          'Prépare un lot : fichiers à ajouter ou à mettre à jour (files), chemins à retirer (remove). files : chemin relatif dans le corpus, taille en octets et SHA-256 de chaque original, calculés sur les octets réels. Par défaut les fichiers non cités restent en place. complete=true décrit le corpus entier et retire tout fichier non cité : réserver à un dossier source complet, sans remove. Au-delà de 500 fichiers, utiliser cahier_files_inventory. Regrouper les fichiers en un seul lot et vérifier d’abord les chemins avec l’utilisateur. Si state vaut staging, envoyer les octets inchangés de chaque élément de missing vers son uploadUrl, depuis l’environnement d’exécution de code : curl --fail-with-body -T FICHIER -H "Authorization: Bearer TICKET" UPLOAD_URL. Puis appeler cahier_files_commit. Sinon, tout est déjà présent. Relancer avec le même lot rend le même runId, les fichiers restants et un nouveau ticket. Ne jamais afficher le ticket. Aucun fichier publié ne change.',
        inputSchema: uploadLot(500),
        annotations: { ...annotations, readOnlyHint: false },
        _meta: { securitySchemes: corpusSecurity },
      },
      (lot) =>
        corpusCall("upload-begin", { lot }, (result) =>
          uploadInstructions(env, identity.userId, result),
        ),
    );
    registerTool(
      "cahier_files_inventory",
      {
        title: "Préparer un grand envoi de fichiers",
        description:
          'Pour un lot de plus de 500 fichiers (20 000 au plus). Rend une adresse et un ticket pour y envoyer un fichier JSON contenant les mêmes champs que cahier_files_begin ({"files":[…],"complete":true}) : curl --fail-with-body -T inventaire.json -H "Authorization: Bearer TICKET" UPLOAD_URL. La réponse est celle de cahier_files_begin, avec un nouveau ticket pour les fichiers. L’enregistrer dans un fichier et la traiter par script. Ne jamais afficher le ticket.',
        inputSchema: {},
        annotations,
        _meta: { securitySchemes: corpusSecurity },
      },
      () =>
        corpusCall("status", {}, () => {
          const ticket = createUploadTicket(env, identity.userId, INVENTORY);
          return {
            uploadUrl: `${env.CAHIER_BACKEND_URL}${UPLOAD_PATH}${INVENTORY}`,
            ticket: ticket.token,
            ticketExpiresAt: ticket.expiresAt,
          };
        }),
    );
    registerTool(
      "cahier_files_commit",
      {
        title: "Valider un envoi de fichiers",
        description:
          "Valide atomiquement le dernier lot préparé une fois tous ses fichiers reçus. Si removedCount n’est pas nul, montrer à l’utilisateur les chemins retirés et obtenir son accord, puis passer ce nombre dans removed. Rend un reçu durable. Publication automatique à 20 h Paris, ou après validation si cette heure est passée. CORPUS_INCOMPLETE : terminer les envois. CORPUS_REMOVALS_NOT_CONFIRMED : removed ne correspond pas à removedCount. CORPUS_UPLOAD_RUN_REQUIRED ou CORPUS_BASE_CHANGED_REINVENTORY_REQUIRED : reprendre la préparation du lot. Répéter rend le même reçu sans doublon.",
        inputSchema: {
          runId: z.string(),
          removed: z.number().int().min(0).optional(),
        },
        annotations: {
          ...annotations,
          readOnlyHint: false,
          destructiveHint: true,
        },
        _meta: { securitySchemes: corpusSecurity },
      },
      (args) => corpusCall("upload-commit", args),
    );
    registerTool(
      "cahier_corpus_status",
      {
        title: "Reprendre le transfert du corpus",
        description:
          "État durable et page de 100 fichiers encore manquants. Réutiliser runId après interruption. CORPUS_RETENTION_RETRY_REQUIRED : attendre storage.cleanup.retryAt et relire le statut. Reprendre le même envoi dès que deficitBytes vaut zéro et qu’aucun quota journalier ne bloque, même si les reprises des autres erreurs sont épuisées. En cas de manque durable, consulter deficitBytes sans répéter l’envoi.",
        inputSchema: {
          runId: z.string().optional(),
          offset: z.number().int().min(0).optional(),
        },
        annotations,
        _meta: { securitySchemes: corpusSecurity },
      },
      (args) => corpusCall("status", args),
    );
  } else {
    registerTool(
      "cahier_corpus_begin",
      {
        title: "Préparer le corpus complet",
        description:
          "Prépare un inventaire récursif complet schema_version 3 du dossier de la Bibliothèque configuré. Renseigner folder.path avec le chemin exact du dossier racine renvoyé par la Bibliothèque. Accepte les versions nulles. Renvoie un runId durable et les premiers fichiers manquants. Anticipe le besoin de stockage. Aucun fichier publié ne change.",
        inputSchema: { manifest: fileSchema },
        annotations: {
          ...annotations,
          readOnlyHint: false,
          openWorldHint: true,
        },
        _meta: {
          securitySchemes: corpusSecurity,
          "openai/fileParams": ["manifest"],
        },
      },
      ({ manifest }) => corpusCall("begin", { url: manifest.download_url }),
    );
    registerTool(
      "cahier_corpus_status",
      {
        title: "Reprendre le transfert du corpus",
        description:
          "État durable et page de 100 fichiers encore manquants. Réutiliser runId après interruption. CORPUS_RETENTION_RETRY_REQUIRED : attendre storage.cleanup.retryAt et relire le statut. Reprendre le même envoi dès que deficitBytes vaut zéro et qu’aucun quota journalier ne bloque, même si les reprises des autres erreurs sont épuisées. En cas de manque durable, consulter deficitBytes sans répéter l’envoi.",
        inputSchema: {
          runId: z.string().optional(),
          offset: z.number().int().min(0).optional(),
        },
        annotations,
        _meta: { securitySchemes: corpusSecurity },
      },
      (args) => corpusCall("status", args),
    );
    registerTool(
      "cahier_corpus_file",
      {
        title: "Transférer un original du corpus",
        description:
          "Transfère un original inchangé en flux vers le stockage privé (256 Mio maximum), vérifie taille et SHA-256. metadataAfter doit correspondre aux métadonnées normalisées de l’inventaire, contrôlées après téléchargement. Aucun code du fichier n’est exécuté et aucune publication effectuée.",
        inputSchema: {
          runId: z.string(),
          libraryId: z.string(),
          file: fileSchema,
          sha256: z.string().regex(/^[a-f0-9]{64}$/),
          metadataAfter: z.record(z.string(), z.unknown()),
        },
        annotations: {
          ...annotations,
          readOnlyHint: false,
          openWorldHint: true,
        },
        _meta: {
          securitySchemes: corpusSecurity,
          "openai/fileParams": ["file"],
        },
      },
      ({ file, ...args }) =>
        corpusCall("file", { ...args, url: file.download_url }),
    );
    registerTool(
      "cahier_corpus_commit",
      {
        title: "Valider le corpus complet",
        description:
          "Valide atomiquement un transfert complet après un second inventaire récursif identique. Refuse les fichiers manquants ou les modifications concurrentes. Rend un reçu durable. Publication automatique à 20 h Paris, ou après validation si cette heure est passée. Répéter rend le même reçu sans doublon.",
        inputSchema: { runId: z.string(), manifest: fileSchema },
        annotations: {
          ...annotations,
          readOnlyHint: false,
          openWorldHint: true,
        },
        _meta: {
          securitySchemes: corpusSecurity,
          "openai/fileParams": ["manifest"],
        },
      },
      ({ runId, manifest }) =>
        corpusCall("commit", { runId, url: manifest.download_url }),
    );
    registerTool(
      "cahier_corpus_pack",
      {
        title: "Transférer un lot du corpus",
        description:
          "Reçoit un ZIP de 100 petits fichiers maximum : manifest.json {files:[{libraryId,metadataAfter,sha256}]} et files/<libraryId>. Limites : 8 Mio compressés, 16 Mio décompressés. Valide tout le lot avant de l’enregistrer. Utiliser cahier_corpus_file pour les gros originaux.",
        inputSchema: { runId: z.string(), archive: fileSchema },
        annotations: {
          ...annotations,
          readOnlyHint: false,
          openWorldHint: true,
        },
        _meta: {
          securitySchemes: corpusSecurity,
          "openai/fileParams": ["archive"],
        },
      },
      ({ runId, archive }) =>
        corpusCall("pack", { runId, url: archive.download_url }),
    );
  }
  async function run(
    schema: z.ZodType<Record<string, unknown>>,
    action: () => Promise<unknown>,
  ) {
    try {
      const raw = await action();
      if (raw && typeof raw === "object" && "error" in raw)
        throw new TransferError(String(raw.error));
      const result = schema.parse(raw);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
        structuredContent: result,
      };
    } catch (error) {
      const code = transferFailure(error);
      console.warn({ event: "cahier_transfer_error", code });
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: code,
          },
        ],
      };
    }
  }
  registerTool(
    "get_profile",
    {
      title: `Compte ${siteName}`,
      description:
        "Identité du compte connecté, sans clé ni contenu de document.",
      inputSchema: {},
      outputSchema: { id: z.string().min(1).regex(/\S/), name: z.string() },
      annotations,
      _meta: { securitySchemes, "openai/profile": true },
    },
    async () => {
      const profile = {
        id: identity.userId,
        name: `Administrateur · ${siteName}`,
      };
      return {
        content: [{ type: "text", text: JSON.stringify(profile) }],
        structuredContent: profile,
      };
    },
  );
  if (client.app === "chatgpt") {
    registerTool(
      "cahier_sync_status",
      {
        title: "État du transfert",
        description:
          "Dernier reçu et empreintes des quatre documents configurés.",
        inputSchema: {},
        outputSchema: statusSchema,
        annotations,
        _meta: { securitySchemes },
      },
      () => run(statusSchema, () => archive(env).libraryStatus()),
    );
    registerTool(
      "cahier_preview_library",
      {
        title: "Vérifier l’export de la Bibliothèque",
        description:
          "Vérifie le ZIP Work (manifest.json schema_version 2 et les quatre originaux), compare les octets avec le site et retourne un proposalId. Aucune importation. Les identités et versions de la source sont attestées par le manifeste Work.",
        inputSchema: { archive: fileSchema },
        outputSchema: previewSchema,
        annotations: { ...annotations, openWorldHint: true },
        _meta: { securitySchemes, "openai/fileParams": ["archive"] },
      },
      ({ archive: file }) =>
        run(previewSchema, async () =>
          archive(env).libraryPreview(
            await downloadWorkFile(file.download_url),
          ),
        ),
    );
    registerTool(
      "cahier_import_library",
      {
        title: "Préparer les nouvelles versions",
        description:
          "Après cahier_preview_library, enregistre les contenus nouveaux du même ZIP avec le proposalId reçu. Ne publie pas. Répéter une proposition validée rend le reçu sans doublon. Ne signalez à l’utilisateur que notify=true ou une erreur.",
        inputSchema: {
          archive: fileSchema,
          proposalId: z.string().regex(/^[a-f0-9]{64}$/),
        },
        outputSchema: receiptSchema,
        annotations: {
          ...annotations,
          readOnlyHint: false,
          openWorldHint: true,
        },
        _meta: { securitySchemes, "openai/fileParams": ["archive"] },
      },
      ({ archive: file, proposalId }) =>
        run(receiptSchema, async () =>
          archive(env).libraryApply(
            await downloadWorkFile(file.download_url),
            proposalId,
          ),
        ),
    );
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    // 500 long paths do not fit in the limit used for file references.
    maxRequestBodySize:
      client.app === "claude" ? CLAUDE_MCP_BODY_LIMIT : 65536,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}
