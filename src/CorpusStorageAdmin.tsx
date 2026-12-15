import { HardDrive } from "lucide-react";
import type { CorpusStorageStatus } from "../shared/corpus.ts";
import { date, time } from "./ui.tsx";

const cleanupLabels = {
  idle: { text: "Aucun nettoyage en cours", tone: "neutral" },
  running: { text: "Nettoyage en cours", tone: "success" },
  "daily-quota": { text: "Quota journalier atteint", tone: "waiting" },
  capacity: { text: "Capacité insuffisante", tone: "waiting" },
};

function octets(bytes: number) {
  return `${bytes.toLocaleString("fr-FR")} ${bytes === 1 ? "octet" : "octets"}`;
}

function volume(bytes: number) {
  if (bytes < 1024) return octets(bytes);
  const scale = Math.min(3, Math.floor(Math.log2(bytes) / 10));
  return `${(bytes / 1024 ** scale).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} ${["Kio", "Mio", "Gio"][scale - 1]}`;
}

function pruneSummary({ contents, bytes }: CorpusStorageStatus["totalPruned"]) {
  return `${volume(bytes)} · ${contents.toLocaleString("fr-FR")} contenu${contents === 1 ? "" : "s"}`;
}

export function CorpusStorageAdmin({
  storage,
}: {
  storage: CorpusStorageStatus;
}) {
  const { cleanup, lastPrune } = storage;
  const label = cleanupLabels[cleanup.state];
  const rows = [
    [
      "Volume des fichiers / plafond",
      `${volume(storage.storedBytes)} / ${volume(storage.fileLimit)}`,
    ],
    ["Espace réservé aux transferts", volume(storage.reservedBytes)],
    ["Espace libre pour les fichiers", volume(storage.freeBytes)],
    ["Espace récupérable", volume(storage.recoverableBytes)],
    ["Contenus protégés", volume(storage.protectedBytes)],
    ...(storage.databaseBytes !== undefined &&
    storage.databaseLimit !== undefined
      ? [
          [
            "Base SQLite utilisée / plafond",
            `${volume(storage.databaseBytes)} / ${volume(storage.databaseLimit)}`,
          ],
        ]
      : []),
    [
      "Dernière passe de nettoyage",
      lastPrune
        ? `${pruneSummary(lastPrune)} · ${date(lastPrune.at)} à ${time(lastPrune.at)}`
        : "Aucune passe enregistrée",
    ],
    ["Cumul du nettoyage", pruneSummary(storage.totalPruned)],
  ];
  return (
    <section
      className="panel corpus-storage-panel"
      aria-labelledby="corpus-storage-title"
    >
      <div className="maintenance-heading">
        <div className="panel-label">
          <HardDrive size={20} aria-hidden="true" />
          <h2 id="corpus-storage-title">Stockage du corpus</h2>
        </div>
        <span className={`status-badge ${label.tone}`} role="status">
          {label.text}
        </span>
      </div>
      <p>Plafonds de cette installation.</p>
      <dl className="corpus-storage-metrics">
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {cleanup.state === "daily-quota" && (
        <p>
          {cleanup.quotaCode === "CORPUS_DAILY_WRITE_LIMIT"
            ? "Quota d’écriture épuisé."
            : cleanup.quotaCode === "CORPUS_DAILY_READ_LIMIT"
              ? "Quota de lecture épuisé."
              : "Le nettoyage attend le renouvellement du quota."}
          {cleanup.retryAt && (
            <>
              {" "}
              Reprise prévue le {date(cleanup.retryAt)} à{" "}
              {time(cleanup.retryAt)} (Paris).
            </>
          )}
        </p>
      )}
      {cleanup.state === "capacity" && cleanup.deficitBytes > 0 ? (
        <p className="notice error" role="alert">
          Il manque {octets(cleanup.deficitBytes)} pour recevoir le lot, même
          après récupération de l’espace disponible.
        </p>
      ) : cleanup.targetDeficitBytes > 0 ? (
        <p className="notice error" role="alert">
          Les fichiers protégés laissent une marge inférieure à la cible de{" "}
          {octets(cleanup.targetDeficitBytes)}.
        </p>
      ) : null}
    </section>
  );
}
