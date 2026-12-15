import type { IndexStatus } from "../shared/search.ts";

export function CoverageDetails({ status }: { status?: IndexStatus }) {
  return (
    <details className="coverage-details">
      <summary>Comprendre la couverture</summary>
      {status && (
        <p>
          {status.indexed.toLocaleString("fr-FR")} contenus distincts dans
          l’index, dont {status.partial.toLocaleString("fr-FR")} analysés en
          partie. Un même contenu peut être utilisé par plusieurs fichiers : ces
          compteurs sont différents du nombre de fichiers examinés.
        </p>
      )}
      <p>
        {status?.mode === "ingest"
          ? "La recherche porte sur les textes Markdown, TXT, CSV, JSON, JSONL et HTML."
          : "La recherche porte sur les textes Markdown, TXT, CSV, JSON et JSONL. Les liens sont aussi analysés dans les HTML."}{" "}
        Les PDF, images et pièces internes aux ZIP ne sont pas indexés.
      </p>
      <p>
        L’analyse lit les{" "}
        {((status?.limits.fileBytes ?? 262144) / 1024).toLocaleString("fr-FR")}{" "}
        premiers Kio par fichier et retient au plus 256 références distinctes.
        Un plafond de références ne signifie pas que le texte est tronqué.
        L’affichage des mentions est limité à 100 documents.
      </p>
      <p>
        {status?.mode === "ingest"
          ? "Ces limites s’appliquent à l’indexation de chaque nouvel original."
          : "Terminer ou reprendre le traitement ne lève pas ces limites."}{" "}
        Les originaux restent consultables et téléchargeables.
      </p>
    </details>
  );
}
