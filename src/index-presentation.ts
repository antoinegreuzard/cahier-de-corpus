import type { IndexStatus, Relations } from "../shared/search.ts";
export function indexPresentation(status: IndexStatus) {
  if (status.complete)
    return {
      label: "Traitement terminé",
      tone: "success",
      description:
        "Tous les fichiers éligibles ont été examinés." +
        (!status.enabled
          ? " L’analyse des prochaines publications est suspendue."
          : ""),
    };
  if (status.mode === "ingest")
    return {
      label: "En attente de publication",
      tone: "neutral",
      description: "Les textes sont indexés à la réception des fichiers.",
    };
  if (!status.enabled)
    return {
      label: status.indexed ? "En pause" : "À activer",
      tone: "neutral",
      description: status.indexed
        ? "Les résultats déjà indexés restent disponibles."
        : "Activez l’index pour rechercher à l’intérieur des textes.",
    };
  if (status.paused === "daily-budget") {
    const at = new Date(Date.parse(status.day + "T00:00:00Z") + 86460000);
    const next = Number.isNaN(at.getTime())
      ? "au prochain renouvellement du budget"
      : "le " +
        new Intl.DateTimeFormat("fr-FR", {
          day: "numeric",
          month: "short",
          timeZone: "Europe/Paris",
        }).format(at) +
        " à " +
        new Intl.DateTimeFormat("fr-FR", {
          hour: "2-digit",
          minute: "2-digit",
          timeZone: "Europe/Paris",
        }).format(at) +
        " (Paris)";
    return {
      label: "Reprise programmée",
      tone: "waiting",
      description: `Budget du jour atteint. Reprise automatique ${next}.`,
    };
  }
  if (status.paused) {
    const reasons: Record<string, string> = {
      "storage-budget": "Le plafond de stockage de l’index est atteint.",
      "original-unavailable":
        "Un original est indisponible. Vérifiez sa réception avant de réessayer.",
      "index-error": "L’analyse a rencontré une erreur. Vous pouvez réessayer.",
    };
    return {
      label: "Action requise",
      tone: "waiting",
      description:
        reasons[status.paused] || "L’indexation nécessite une vérification.",
    };
  }
  return {
    label: "En cours",
    tone: "success",
    description:
      status.snapshotCurrent === false
        ? "Une nouvelle publication reste à analyser. Les compteurs décrivent l’index précédent."
        : status.cleanupPending
          ? "Les fichiers ont été examinés. La mise à jour de l’index se termine."
          : "Les résultats s’enrichissent au fil de l’analyse.",
  };
}

export function relationCoverageMessages(
  data: Relations,
  direction: "outgoing" | "incoming",
) {
  const coverage = data.coverage;
  if (!coverage)
    return direction === "outgoing"
      ? !data.analyzed
        ? ["Les liens de ce fichier n’ont pas été analysés."]
        : data.partial
          ? [
              "Analyse partielle : la cause de cette ancienne analyse n’est pas détaillée.",
            ]
          : []
      : data.incomingPartial
        ? [
            "La couverture des mentions est partielle ; sa cause n’est pas détaillée.",
          ]
        : [];
  const messages = {
    "text-limit": `Seuls les ${coverage.index.limits.fileBytes / 1024} premiers Kio de ce document ont été analysés. Des liens peuvent manquer dans la suite.`,
    "link-limit":
      "Le plafond de 256 références distinctes est atteint pour ce document. D’autres références peuvent manquer.",
    "text-encoding":
      "L’encodage de ce fichier n’est pas reconnu (UTF-8 ou UTF-16 attendus) ou son texte est altéré. Des mots et des liens peuvent manquer.",
    "legacy-partial":
      "Cette ancienne analyse est partielle ; sa cause exacte n’a pas été conservée.",
    "not-analyzed":
      "Les liens de ce fichier n’ont pas été analysés dans l’index disponible.",
    "unsupported-format":
      "Ce format ne fait pas partie de l’analyse des liens.",
    processing: `Le traitement du corpus n’est pas terminé. ${indexPresentation(coverage.index).description}`,
    "corpus-partial":
      "Certaines mentions peuvent manquer, car des documents n’ont été analysés qu’en partie.",
    "mentions-limit":
      "L’affichage est limité à 100 mentions. D’autres documents peuvent citer cette pièce.",
    "scan-limit":
      "Le plafond de références parcourues est atteint. Certaines mentions peuvent manquer.",
    "different-snapshot":
      "L’index couvre un autre instantané. Seuls les contenus encore présents dans l’index peuvent fournir des liens pour cette version.",
  };
  return coverage[direction].map((reason) => messages[reason]);
}
