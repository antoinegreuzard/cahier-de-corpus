"use client";
import { useRef, useState, type FormEvent } from "react";
import { Copy, KeyRound, Mail, ShieldCheck, X } from "lucide-react";
import { api, useData, useRefresh } from "./data.tsx";
import { State, date } from "./ui.tsx";
import { errorMessage } from "../shared/errors.ts";
import type {
  ReaderAccessStatus,
  ReaderGrant,
} from "../shared/reader-access.ts";

export function ReaderAccessAdmin() {
  const { refresh, changed } = useRefresh();
  const state = useData<ReaderAccessStatus>("/api/admin/readers", refresh);
  const [email, setEmail] = useState("");
  const [label, setLabel] = useState("");
  const [key, setKey] = useState("");
  const [keyId, setKeyId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
  const keyField = useRef<HTMLInputElement>(null);
  async function create(event: FormEvent, kind: "google" | "key") {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await api<{ grant: ReaderGrant; key?: string }>(
        "/api/admin/readers",
        {
          method: "POST",
          body: JSON.stringify(
            kind === "google" ? { kind, email } : { kind, label },
          ),
        },
      );
      if (kind === "key") {
        setKey(result.key || "");
        setKeyId(result.grant.id);
        setLabel("");
      } else setEmail("");
      setMessage(
        kind === "google"
          ? "Compte autorisé en consultation."
          : "Clé créée. Conservez-la avant de quitter cette page.",
      );
      changed();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function revoke(id: string) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api(`/api/admin/readers/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      setConfirm(null);
      if (id === keyId) setKey("");
      setMessage(
        "Accès révoqué. Ses sessions sont refusées dès la prochaine requête.",
      );
      changed();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(key);
      setMessage("Clé copiée. Transmettez-la uniquement à son destinataire.");
    } catch {
      keyField.current?.focus();
      keyField.current?.select();
      setMessage("Copiez la clé sélectionnée manuellement.");
    }
  }
  return (
    <section
      className="panel reader-access-panel"
      aria-label="Accès en consultation"
      aria-busy={busy}
    >
      <details>
        <summary>
          <h2>
            <ShieldCheck size={20} aria-hidden="true" />
            Accès en consultation
            {state.data && (
              <span className="status-badge">
                {state.data.grants.filter((g) => !g.revokedAt).length} actif(s)
              </span>
            )}
          </h2>
        </summary>
        <p>
          Autorisez une personne à lire et télécharger les documents, sans
          import, publication ni modification. Vos accès administrateur et la
          clé de consultation existante restent inchangés.
        </p>
        <State state={state}>
          {(data) => (
            <>
              {!data.googleAvailable && (
                <p className="notice">
                  La connexion Google n’est pas activée dans cet environnement.
                  Vous pouvez préparer les autorisations ; elles fonctionneront
                  après son activation.
                </p>
              )}
              <div className="reader-access-forms">
                <form onSubmit={(e) => create(e, "google")}>
                  <h3>
                    <Mail size={18} aria-hidden="true" />
                    Compte Google
                  </h3>
                  <label htmlFor="reader-email">Adresse Google</label>
                  <input
                    id="reader-email"
                    type="email"
                    maxLength={254}
                    required
                    autoComplete="off"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                  <button className="button" disabled={busy}>
                    Autoriser le compte
                  </button>
                </form>
                <form onSubmit={(e) => create(e, "key")}>
                  <h3>
                    <KeyRound size={18} aria-hidden="true" />
                    Clé individuelle
                  </h3>
                  <label htmlFor="reader-key-label">Nom de la clé</label>
                  <input
                    id="reader-key-label"
                    maxLength={100}
                    required
                    autoComplete="off"
                    placeholder="Ex. Camille — consultation"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                  />
                  <button className="button" disabled={busy || Boolean(key)}>
                    Créer une clé
                  </button>
                </form>
              </div>
              {key && (
                <div className="reader-new-key">
                  <label htmlFor="reader-new-key">
                    Nouvelle clé de consultation
                  </label>
                  <p>
                    Cette clé n’est affichée qu’une fois. Conservez-la dans un
                    endroit sûr : elle ne pourra pas être récupérée après votre
                    départ.
                  </p>
                  <input
                    ref={keyField}
                    id="reader-new-key"
                    readOnly
                    value={key}
                    autoComplete="off"
                    spellCheck={false}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <div className="reader-access-actions">
                    <button className="button" onClick={copy}>
                      <Copy size={16} aria-hidden="true" />
                      Copier la clé
                    </button>
                    <button className="text-link" onClick={() => setKey("")}>
                      J’ai conservé la clé
                    </button>
                  </div>
                </div>
              )}
              {message && (
                <p className="notice success" role="status">
                  {message}
                </p>
              )}
              {error && (
                <p className="notice error" role="alert">
                  {error}
                </p>
              )}
              {data.grants.length ? (
                <ul className="reader-access-list">
                  {data.grants.map((grant) => (
                    <li key={grant.id}>
                      <div className="reader-access-identity">
                        <strong>{grant.label}</strong>
                        <small>
                          {grant.kind === "google"
                            ? "Google"
                            : "Clé individuelle"}{" "}
                          ·{" "}
                          {grant.revokedAt
                            ? `Révoqué le ${date(grant.revokedAt)}`
                            : grant.lastUsedAt
                              ? `Dernière connexion : ${date(grant.lastUsedAt)}`
                              : "Jamais utilisé"}
                        </small>
                      </div>
                      {grant.revokedAt ? (
                        <span className="status-badge">Révoqué</span>
                      ) : confirm === grant.id ? (
                        <div className="reader-revoke-confirm">
                          <p>
                            Révoquer l’accès de {grant.label} et ses sessions ?
                          </p>
                          <div className="reader-access-actions">
                            <button
                              className="button"
                              disabled={busy}
                              onClick={() => revoke(grant.id)}
                            >
                              Confirmer la révocation
                            </button>
                            <button
                              className="text-link"
                              disabled={busy}
                              onClick={() => setConfirm(null)}
                            >
                              Annuler
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          className="button"
                          disabled={busy}
                          onClick={() => setConfirm(grant.id)}
                          aria-label={`Révoquer ${grant.label}`}
                        >
                          <X size={16} aria-hidden="true" />
                          Révoquer
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="reader-access-empty">
                  Aucun accès individuel autorisé. Ajoutez-en uniquement lorsque
                  vous souhaitez ouvrir la consultation.
                </p>
              )}
            </>
          )}
        </State>
      </details>
    </section>
  );
}
