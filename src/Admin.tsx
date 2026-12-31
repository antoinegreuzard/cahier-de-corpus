"use client";
import type { FormEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { FILE_IMPORT_ORIGIN } from "../shared/branding.ts";
import { errorMessage } from "../shared/errors.ts";
import type {
  AdminStatus,
  ImportResult,
  LibrarySync,
} from "../shared/types.ts";

import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Clock3,
  Download,
  FileText,
  LockKeyhole,
  Plus,
  RefreshCw,
  Upload,
} from "lucide-react";

import { AppLink } from "./AppLink.tsx";
import { IndexAdmin } from "./IndexAdmin.tsx";
import { ReaderAccessAdmin } from "./ReaderAccessAdmin.tsx";
import { HomeDocumentsAdmin } from "./HomeDocumentsAdmin.tsx";
import { api, logout, useData, usePageData } from "./data.tsx";
import {
  categories,
  date,
  PageTitle,
  State,
  time,
  type AdminProps,
} from "./ui.tsx";
function SyncConnection({
  sync,
  failed,
}: {
  sync: LibrarySync;
  failed: boolean;
}) {
  const interrupted =
    sync.lastAttempt?.outcome === "running" &&
    Date.now() - Date.parse(sync.lastAttempt.at) > 5 * 60 * 1000;
  const failureMessages: Record<string, string> = {
    CORPUS_CPU_LIMIT_REACHED:
      "La préparation a dépassé le temps de calcul autorisé.",
    CORPUS_DAILY_WRITE_LIMIT:
      "Le quota quotidien d’écriture est atteint. La reprise doit attendre son renouvellement.",
    CORPUS_DAILY_READ_LIMIT:
      "Le quota quotidien de lecture est atteint. La reprise doit attendre son renouvellement.",
    CORPUS_INCOMPLETE:
      "Le lot n’a pas été validé : certains fichiers restent à recevoir.",
  };
  return (
    <div className="connection panel sync-panel">
      <span
        className={`connection-dot ${sync.lastCompletedAt && !failed && !interrupted ? "connected" : ""}`}
      />
      <div>
        <strong>
          {sync.method === "work"
            ? "Réception depuis Work"
            : sync.method === "folder"
              ? "Dossier source configuré"
              : sync.method === "collector"
                ? "Réception depuis un collecteur"
                : sync.method === "source"
                  ? "Source configurée"
                  : "Imports manuels"}
        </strong>
        <p>
          {sync.lastCompletedAt
            ? `Dernier lot validé : ${date(sync.lastCompletedAt)} à ${time(sync.lastCompletedAt)} (Paris).`
            : sync.method === "work"
              ? "Aucun lot Work encore validé."
              : "Aucune synchronisation automatique enregistrée."}
        </p>
        {sync.active && (
          <p>
            Transfert en cours : {sync.active.received.toLocaleString("fr-FR")}{" "}
            / {sync.active.total.toLocaleString("fr-FR")} fichiers reçus.
          </p>
        )}
        {sync.lastAttempt?.outcome === "failed" ? (
          <p role="status">
            {failureMessages[sync.lastAttempt.code || ""] ||
              "Le dernier essai de réception a échoué."}{" "}
            Consultez le compte rendu de la synchronisation.
          </p>
        ) : interrupted ? (
          <p role="status">
            Le dernier essai de réception n’a pas abouti. Consultez le compte
            rendu de la synchronisation avant de reprendre.
          </p>
        ) : (
          sync.lastAttempt?.operation === "begin" && (
            <p>
              Dernier inventaire{" "}
              {sync.lastAttempt.outcome === "running"
                ? "en préparation"
                : "accepté"}{" "}
              : {date(sync.lastAttempt.at)} à {time(sync.lastAttempt.at)}{" "}
              (Paris).
            </p>
          )
        )}
        {sync.method === "work" && (
          <p>
            La tâche de synchronisation est gérée dans Work ; cet indicateur
            décrit les lots reçus par le site.
          </p>
        )}
      </div>
    </div>
  );
}

const corpusSources = {
  directory: "Dossier local",
  "google-drive": "Google Drive",
  onedrive: "OneDrive",
  s3: "Amazon S3",
};
type CorpusSyncStatus = {
  source: keyof typeof corpusSources;
  job: {
    state: "queued" | "running" | "complete" | "failed";
    at: string;
    error?: string;
  } | null;
};
const corpusSyncPath = "/api/admin/corpus-sync";
const corpusSyncMessages = {
  queued: "Synchronisation en attente.",
  running: "Synchronisation en cours.",
  complete: "Synchronisation terminée.",
  failed: "La synchronisation a échoué.",
};
function syncActive(job: CorpusSyncStatus["job"] | undefined) {
  return job?.state === "queued" || job?.state === "running";
}
function CorpusSyncPanel({
  changed,
  refresh,
}: Pick<AdminProps, "changed" | "refresh">) {
  const [status, setStatus] = useState<CorpusSyncStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [startError, setStartError] = useState("");
  const previousActive = useRef(false);

  useEffect(() => {
    if (starting) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function readStatus() {
      try {
        const next = await api<CorpusSyncStatus>(corpusSyncPath, {
          signal: abort.signal,
        });
        if (abort.signal.aborted) return;
        const wasActive = previousActive.current;
        previousActive.current = syncActive(next.job);
        setStatus(next);
        setLoadError("");
        if (wasActive && !previousActive.current) changed();
      } catch {
        if (abort.signal.aborted) return;
        setLoadError("Impossible de consulter l’état de la synchronisation.");
      }
      if (previousActive.current) timer = setTimeout(readStatus, 2000);
    }
    void readStatus();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [changed, refresh, starting]);

  async function synchronize() {
    setStarting(true);
    setStartError("");
    try {
      const next = await api<CorpusSyncStatus>(corpusSyncPath, {
        method: "POST",
      });
      previousActive.current = syncActive(next.job);
      setStatus(next);
      if (!previousActive.current) changed();
    } catch (error) {
      setStartError(errorMessage(error));
    } finally {
      setStarting(false);
    }
  }
  const job = status?.job;
  const message =
    job?.error === "CORPUS_STORAGE_BUDGET_REACHED"
      ? "La capacité de stockage de cette installation bloque la réception du lot."
      : job?.error === "CORPUS_RETENTION_RETRY_REQUIRED"
        ? "Le nettoyage libère de la place avant la reprise."
        : job && corpusSyncMessages[job.state];
  return (
    <section className="panel">
      <div className="panel-label">
        <RefreshCw size={20} aria-hidden="true" />
        <h2>Synchroniser le corpus</h2>
      </div>
      {status && <p>Source configurée · {corpusSources[status.source]}</p>}
      <p role="status">
        {job
          ? `${message} ${date(job.at)} à ${time(job.at)} (Paris).`
          : status
            ? "Aucune synchronisation enregistrée."
            : loadError
              ? ""
              : "Chargement de l’état…"}
      </p>
      {(startError || loadError) && (
        <p className="notice error" role="alert">
          {startError || loadError}
        </p>
      )}
      <button
        type="button"
        className="button primary full"
        disabled={!status || starting || syncActive(job)}
        onClick={() => void synchronize()}
      >
        {starting ? "Démarrage…" : "Lancer la synchronisation"}
      </button>
    </section>
  );
}
export function Admin() {
  const { overview, changed, refresh } = usePageData();
  const session = useData<{ authenticated: boolean }>(
    "/api/admin/session",
    refresh,
  );
  const [token, setToken] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/auth/admin-key", {
        method: "POST",
        body: JSON.stringify({ token }),
      });
      setToken("");
      changed();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageTitle
        eyebrow="L’ATELIER"
        title="Gérer les archives"
        description="Importer les sources, conserver leurs versions et préparer les prochaines publications."
      />
      <State state={session}>
        {(data) =>
          data.authenticated ? (
            <AdminWorkspace
              overview={overview}
              changed={changed}
              refresh={refresh}
            />
          ) : (
            <form className="login-panel" onSubmit={login}>
              <LockKeyhole size={28} strokeWidth={1.3} />
              <h2>Accès à l’atelier</h2>
              <p>
                L’import et la publication nécessitent votre clé
                d’administration, distincte de la clé de consultation.
              </p>
              <label htmlFor="admin-token">Clé d’administration</label>
              <input
                id="admin-token"
                type="password"
                autoComplete="current-password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                required
              />
              {error && (
                <p className="notice error" role="alert">
                  {error}
                </p>
              )}
              <button className="button primary" disabled={busy}>
                {busy ? "Connexion…" : "Se connecter"}
                <ArrowRight size={17} />
              </button>
            </form>
          )
        }
      </State>
    </>
  );
}
function AdminWorkspace({ overview, changed, refresh }: AdminProps) {
  const state = useData<AdminStatus>("/api/admin/status", refresh);
  const limits = overview.data?.uploadLimits || {
    fileBytes: 10 * 1024 * 1024,
    archiveBytes: 25 * 1024 * 1024,
    totalBytes: 100 * 1024 * 1024,
  };
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [error, setError] = useState("");
  const [note, setNote] = useState({
    title: "",
    content: "",
    category: "travaux",
    sourceDate: "",
    sourceUrl: "",
  });
  async function run(
    fn: () => Promise<string>,
    hint = " Les imports déjà confirmés sont conservés ; un nouvel import identique ne crée pas de doublon.",
  ) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const msg = await fn();
      setMessage(msg);
      changed();
    } catch (e) {
      setError(errorMessage(e) + hint);
    } finally {
      setBusy(false);
    }
  }
  async function importFiles(files: FileList | null) {
    const list = Array.from(files || []).filter(
      (file) =>
        /\.(md|markdown|txt|csv|json|pdf|html?|png|jpe?g|webp|svg|zip)$/i.test(
          file.name,
        ) &&
        !(file.webkitRelativePath || file.name)
          .split("/")
          .some((p) => p.startsWith(".") || p === "node_modules"),
    );
    if (!list.length) return;
    await run(async () => {
      const total: ImportResult = { added: 0, updated: 0, unchanged: 0 };
      const add = (result: ImportResult) => {
        for (const key of ["added", "updated", "unchanged"] as const)
          total[key] += result[key];
      };
      for (const file of list) {
        if (
          file.size >
          (/\.zip$/i.test(file.name)
            ? limits.archiveBytes
            : /\.json$/i.test(file.name)
              ? 140 * 1024 * 1024
              : limits.fileBytes)
        )
          throw new Error(`${file.name} dépasse la taille autorisée.`);
        if (/\.zip$/i.test(file.name))
          add(
            await api<ImportResult>("/api/admin/import-zip", {
              method: "POST",
              body: file,
              headers: { "Content-Type": "application/zip" },
            }),
          );
        else if (/\.json$/i.test(file.name)) {
          const content = await file.text();
          let manifest;
          try {
            manifest = JSON.parse(content);
          } catch {
            /* A source JSON may be malformed; preserve the original. */
          }
          if (
            manifest?.schemaVersion === 1 &&
            Array.isArray(manifest.documents)
          ) {
            if (!manifest.documents.length || manifest.documents.length > 1000)
              throw new Error(
                "Le manifeste doit contenir de 1 à 1 000 versions.",
              );
            for (const record of manifest.documents) {
              const json = JSON.stringify({
                documents: [record],
                historical: true,
              });
              let body: BodyInit = json;
              let headers: Record<string, string> | undefined;
              if (
                json.length > 3 * 1024 * 1024 &&
                typeof CompressionStream === "function"
              ) {
                const stream = new Blob([json])
                  .stream()
                  .pipeThrough(new CompressionStream("gzip"));
                const compressed = await new Response(stream).blob();
                if (compressed.size < json.length) {
                  body = compressed;
                  headers = { "Content-Encoding": "gzip" };
                }
              }
              add(
                await api<ImportResult>("/api/admin/import", {
                  method: "POST",
                  body,
                  headers,
                }),
              );
            }
          } else
            add(
              await api<ImportResult>("/api/admin/import", {
                method: "POST",
                body: JSON.stringify({
                  documents: [
                    {
                      sourceKey: file.webkitRelativePath || file.name,
                      filename: file.name,
                      content,
                      origin: FILE_IMPORT_ORIGIN,
                    },
                  ],
                }),
              }),
            );
        } else {
          const base64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(",")[1]);
            reader.onerror = () =>
              reject(new Error("Lecture du fichier impossible."));
            reader.readAsDataURL(file);
          });
          const name = file.webkitRelativePath || file.name;
          const category = /veille/i.test(name)
            ? "veille"
            : /plan/i.test(name)
              ? "plan"
              : /contact/i.test(name)
                ? "correspondance"
                : /rapport|resultat/i.test(name)
                  ? "resultats"
                  : /suivi|atlas|releve/i.test(name)
                    ? "travaux"
                    : "sources";
          add(
            await api<ImportResult>("/api/admin/import", {
              method: "POST",
              body: JSON.stringify({
                documents: [
                  {
                    sourceKey: name,
                    filename: file.name,
                    dataBase64: base64,
                    category,
                    origin: FILE_IMPORT_ORIGIN,
                  },
                ],
              }),
            }),
          );
        }
      }
      return `${total.added} ajout(s), ${total.updated} nouvelle(s) version(s), ${total.unchanged} inchangé(s). Les documents attendent leur publication.`;
    });
  }
  // When an answer is lost, sending the note again updates the one already
  // received instead of adding a second one. Another note typed over it, with
  // both its title and text changed, must not replace it.
  const sent = useRef<{ id: string; title: string; content: string } | null>(
    null,
  );
  async function saveNote(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    await run(async () => {
      const { title, content } = note;
      const last = sent.current;
      const id =
        last && (last.title === title || last.content === content)
          ? last.id
          : crypto.randomUUID();
      sent.current = { id, title, content };
      await api<ImportResult>("/api/admin/import", {
        method: "POST",
        body: JSON.stringify({
          documents: [
            {
              ...note,
              sourceKey: `notes/${id}.md`,
              filename: "note-de-recherche.md",
              origin: "Note de recherche",
            },
          ],
        }),
      });
      sent.current = null;
      setNote({
        title: "",
        content: "",
        category: "travaux",
        sourceDate: "",
        sourceUrl: "",
      });
      return "Note enregistrée, en attente de publication.";
    });
  }
  return (
    <>
      <div className="admin-toolbar">
        <AppLink className="button" href="/api/export">
          <Download size={16} />
          Exporter les archives publiées
        </AppLink>
        <button
          className="text-link"
          onClick={() =>
            run(async () => {
              await logout();
              return "";
            }, "")
          }
        >
          Se déconnecter
        </button>
      </div>
      {message && (
        <div className="notice success" role="status">
          <Check size={17} />
          {message}
        </div>
      )}
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      <ReaderAccessAdmin />
      <HomeDocumentsAdmin />
      <div className="admin-grid">
        <section className="panel import-panel">
          <div className="panel-label">
            <Upload size={20} />
            <h2>Importer la librairie</h2>
          </div>
          <p>
            Ajoutez un export ZIP, des documents ou un dossier. Le même nom et
            le même chemin mettent à jour le document en conservant ses
            anciennes versions.
          </p>
          <div className="upload-zone">
            <Upload size={30} strokeWidth={1.2} />
            <strong>Les originaux ont toute leur place.</strong>
            <span>Markdown, texte, PDF, images, HTML, CSV, JSON ou ZIP</span>
            <div className="upload-actions">
              <label className={`button primary ${busy ? "disabled" : ""}`}>
                Choisir des fichiers
                <input
                  type="file"
                  multiple
                  disabled={busy}
                  accept=".md,.markdown,.txt,.pdf,.png,.jpg,.jpeg,.webp,.svg,.html,.htm,.csv,.json,.zip"
                  onChange={(e) => {
                    importFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
              </label>
              <label className={`button ${busy ? "disabled" : ""}`}>
                Un dossier
                <input
                  type="file"
                  multiple
                  {...{ webkitdirectory: "" }}
                  disabled={busy}
                  onChange={(e) => {
                    importFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
              </label>
            </div>
            <small>
              {limits.fileBytes / 1024 / 1024} Mo par document ·{" "}
              {limits.archiveBytes / 1024 / 1024} Mo par ZIP ·{" "}
              {limits.totalBytes / 1024 / 1024} Mo décompressés
            </small>
          </div>
          <p className="muted">
            Un export des seuls fichiers courants ne contient pas les versions
            antérieures. Pour reconstituer l’historique complet, importez aussi
            les versions archivées via un manifeste JSON.
          </p>
        </section>
        <div className="admin-status-column">
          <section className="panel publication-panel">
            <div className="panel-label">
              <Clock3 size={20} />
              <h2>Publication quotidienne</h2>
            </div>
            <div className="publication-schedule">
              <strong>
                20<span>h</span>00
              </strong>
              <div>
                Tous les jours<span>Heure de Paris · été et hiver</span>
              </div>
            </div>
            <p>
              Les lots validés deviennent disponibles ensemble à la prochaine
              publication.
            </p>
            <State state={state}>
              {(data) => (
                <>
                  {data.corpusAvailable && (
                    <>
                      <div
                        className={`publication-status ${data.corpusPending ? "waiting" : "success"}`}
                      >
                        {data.corpusPending ? (
                          <>
                            <strong>{data.corpusPending.files}</strong> fichiers
                            du corpus prêts à publier
                          </>
                        ) : (
                          <>
                            <Check size={17} aria-hidden="true" />
                            <span>Tout est publié. Aucun lot en attente.</span>
                          </>
                        )}
                      </div>
                      <button
                        className={`button full ${data.corpusPending ? "primary" : ""}`}
                        disabled={busy || !data.corpusPending}
                        onClick={() => {
                          if (!data.corpusPending) return;
                          const runId = data.corpusPending.runId;
                          void run(async () => {
                            const result = await api<{
                              corpusPublication: { files: number };
                            }>("/api/admin/publish", {
                              method: "POST",
                              body: JSON.stringify({
                                corpusRunId: runId,
                              }),
                            });
                            return `Corpus publié : ${result.corpusPublication.files} fichiers disponibles.`;
                          });
                        }}
                      >
                        {busy ? "Traitement…" : "Publier le corpus maintenant"}
                        <ArrowUpRight size={17} />
                      </button>
                    </>
                  )}
                  {(data.pending > 0 || !data.corpusAvailable) && (
                    <>
                      <div className="pending">
                        <strong>{data.pending}</strong> version
                        {data.pending > 1 ? "s" : ""} en attente
                      </div>
                      <button
                        className="button primary full"
                        disabled={busy || !data.pending}
                        onClick={() =>
                          run(async () => {
                            const result = await api<{
                              publication: { count: number } | null;
                            }>("/api/admin/publish", {
                              method: "POST",
                              body: "{}",
                            });
                            return result.publication
                              ? `${result.publication.count} version(s) publiées.`
                              : "Aucune modification à publier.";
                          })
                        }
                      >
                        {busy ? "Traitement…" : "Publier maintenant"}
                        <ArrowUpRight size={17} />
                      </button>
                    </>
                  )}
                  {data.librarySyncError && (
                    <p className="notice error">
                      La synchronisation du dossier a échoué :{" "}
                      {data.librarySyncError}
                    </p>
                  )}
                </>
              )}
            </State>
          </section>
          <IndexAdmin />
          {state.data?.corpusSyncAvailable ? (
            <CorpusSyncPanel changed={changed} refresh={refresh} />
          ) : (
            <State state={overview}>
              {(data) => (
                <SyncConnection
                  sync={data.librarySync}
                  failed={data.librarySyncFailed}
                />
              )}
            </State>
          )}
        </div>
        <section className="panel note-panel">
          <div className="panel-label">
            <FileText size={20} />
            <h2>Ajouter une note de recherche</h2>
          </div>
          <form onSubmit={saveNote}>
            <div className="form-grid">
              <label>
                Titre
                <input
                  required
                  maxLength={200}
                  value={note.title}
                  onChange={(e) => setNote({ ...note, title: e.target.value })}
                />
              </label>
              <label>
                Catégorie
                <select
                  value={note.category}
                  onChange={(e) =>
                    setNote({ ...note, category: e.target.value })
                  }
                >
                  {Object.entries(categories).map(([value, label]) => (
                    <option value={value} key={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Date du travail, si connue
                <input
                  type="date"
                  value={note.sourceDate}
                  onChange={(e) =>
                    setNote({ ...note, sourceDate: e.target.value })
                  }
                />
              </label>
            </div>
            <label>
              Lien vers la source, facultatif
              <input
                type="url"
                value={note.sourceUrl}
                onChange={(e) =>
                  setNote({ ...note, sourceUrl: e.target.value })
                }
              />
            </label>
            <label>
              Contenu · Markdown accepté
              <textarea
                required
                rows={8}
                value={note.content}
                onChange={(e) => setNote({ ...note, content: e.target.value })}
                placeholder="Observations, méthode, résultats, incertitudes et références…"
              />
            </label>
            <button className="button primary" disabled={busy}>
              Enregistrer la note
              <Plus size={17} />
            </button>
          </form>
        </section>
      </div>
      <State state={state}>
        {(data) =>
          data.documents.some((d) => !d.publication_id) && (
            <section className="panel">
              <h2>Documents en attente</h2>
              {data.documents
                .filter((d) => !d.publication_id)
                .map((d) => (
                  <div className="pending-row" key={d.id}>
                    <span>{d.title}</span>
                    <small>v{d.version}</small>
                  </div>
                ))}
            </section>
          )
        }
      </State>
    </>
  );
}
