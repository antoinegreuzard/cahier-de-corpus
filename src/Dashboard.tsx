"use client";
import type { DocumentCatalog } from "../shared/types.ts";

import {
  ArrowRight,
  ArrowUpRight,
  CircleHelp,
  Clock3,
  Layers,
  Library,
  Newspaper,
} from "lucide-react";

import { AppLink } from "./AppLink.tsx";
import { useData, usePageData } from "./data.tsx";
import { date, DocumentCard, Empty, State } from "./ui.tsx";

export function Dashboard() {
  const { overview, refresh } = usePageData();
  const docs = useData<DocumentCatalog>("/api/home-documents", refresh);
  return (
    <>
      <div className="eyebrow">
        <span className="short-line" />
        UN PROJET, TOUTES SES TRACES
      </div>
      <section className="hero">
        <div>
          <h1>
            Une lettre.
            <br />
            Une recherche <em>ouverte.</em>
          </h1>
          <p>
            Rassembler les sources, suivre les pistes et comprendre les avancées
            du déchiffrement de la lettre Maria. Un carnet commun, sans perdre
            le fil.
          </p>
          <AppLink
            className="button primary"
            href={overview.data?.corpusFiles ? "/corpus" : "/documents"}
          >
            Parcourir les travaux
            <ArrowUpRight size={18} />
          </AppLink>
        </div>
        <aside className="hero-note">
          <span className="note-number">01 / MÉTHODE</span>
          <div className="note-rule" />
          <h2>
            Conserver.
            <br />
            Comparer.
            <br />
            <em>Comprendre.</em>
          </h2>
          <p>
            Une observation n’est pas une traduction. Chaque document garde sa
            source, ses versions et ses incertitudes.
          </p>
          <span className="note-mark">m.</span>
        </aside>
      </section>
      <State state={overview}>
        {(data) => (
          <>
            {!!data.corpusFiles && (
              <p className="notice">
                <AppLink href="/corpus">
                  Parcourir les {data.corpusFiles.toLocaleString("fr-FR")}{" "}
                  fichiers du corpus complet
                </AppLink>{" "}
                : documents, sources, atlas et archives.
              </p>
            )}
            <section className="stats" aria-label="État des archives">
              <div>
                <span>Documents publiés</span>
                <strong>{String(data.documents).padStart(2, "0")}</strong>
                <Library size={22} />
              </div>
              <div>
                <span>Versions conservées</span>
                <strong>{String(data.revisions).padStart(2, "0")}</strong>
                <Layers size={22} />
              </div>
              <div>
                <span>Bilans publiés</span>
                <strong>{String(data.publications).padStart(2, "0")}</strong>
                <Newspaper size={22} />
              </div>
              <div>
                <span>Prochain rendez-vous</span>
                <strong>
                  20<span className="hour">h</span>
                </strong>
                <small>{date(data.nextPublication)} · Paris</small>
              </div>
            </section>
            <div className="section-heading">
              <div>
                <span className="eyebrow">LE FIL DE LA RECHERCHE</span>
                <h2>Documents du projet</h2>
              </div>
              <AppLink className="text-link" href="/documents">
                Toutes les archives
                <ArrowRight size={17} />
              </AppLink>
            </div>
            <State state={docs}>
              {({ documents }) =>
                documents.length ? (
                  <div className="document-grid">
                    {documents.slice(0, 3).map((doc) => (
                      <DocumentCard key={doc.id} doc={doc} />
                    ))}
                  </div>
                ) : data.documents ? (
                  <Empty title="Les documents choisis ne sont plus disponibles.">
                    La sélection de l’accueil doit être mise à jour.{" "}
                    <AppLink href="/documents">
                      Consulter toutes les archives
                    </AppLink>
                  </Empty>
                ) : (
                  <Empty title="Les archives commencent ici.">
                    Importez les documents du dossier « Lettre Maria » pour
                    réunir les travaux, les résultats et leurs sources. Aucun
                    résultat n’est prérempli.
                  </Empty>
                )
              }
            </State>
            <section className="daily-banner">
              <div className="daily-icon">
                <Clock3 size={27} strokeWidth={1.3} />
              </div>
              <div>
                <span className="eyebrow">
                  UN RENDEZ-VOUS AVEC LA RECHERCHE
                </span>
                <h2>Chaque jour, à 20 heures.</h2>
                <p>
                  Les ajouts et les nouvelles versions alimentent
                  automatiquement le journal. Sans changement, aucun bilan
                  artificiel.
                </p>
              </div>
              <AppLink className="button" href="/journal">
                Lire le journal
                <ArrowRight size={17} />
              </AppLink>
            </section>
            <div className="source-note">
              <CircleHelp size={17} />
              <p>
                <strong>Couverture des archives.</strong> {data.coverage}.{" "}
                {data.librarySync.method === "work"
                  ? "Les fichiers sont transmis depuis la Bibliothèque par Work."
                  : data.librarySync.method === "folder"
                    ? "Les fichiers sont synchronisés depuis le dossier source configuré."
                    : "Les fichiers sont ajoutés par import manuel."}
              </p>
            </div>
          </>
        )}
      </State>
    </>
  );
}
