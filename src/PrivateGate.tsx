"use client";
import type { FormEvent } from "react";
import {
  SITE_DESCRIPTION,
  SITE_MONOGRAM,
  SITE_NAME,
} from "../shared/branding.ts";
import { errorMessage } from "../shared/errors.ts";
import type { Access } from "../shared/types.ts";

import { useEffect, useState } from "react";

import { ArrowRight, LockKeyhole } from "lucide-react";

import { AppLink } from "./AppLink.tsx";
import { api, type DataState } from "./data.tsx";

export function PrivateGate({
  state,
  granted,
  authError = false,
}: {
  state: DataState<Access>;
  granted: () => void;
  authError?: boolean;
}) {
  const [key, setKey] = useState(""),
    [error, setError] = useState(() =>
      authError
        ? "Connexion refusée ou expirée. Utilisez votre compte autorisé et réessayez."
        : "",
    ),
    [busy, setBusy] = useState(false),
    [connecting, setConnecting] = useState<"github" | "google" | null>(null);
  useEffect(() => {
    const reset = () => setConnecting(null);
    addEventListener("pageshow", reset);
    return () => removeEventListener("pageshow", reset);
  }, []);
  const providers = state.data?.providers || [];
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (connecting || busy) return;
    setBusy(true);
    setError("");
    try {
      await api("/auth/key", {
        method: "POST",
        body: JSON.stringify({ token: key }),
      });
      setKey("");
      granted();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const keyForm = (
    <form onSubmit={login}>
      <p>Utilisez votre clé de consultation ou d’administration.</p>
      <label htmlFor="access-key">
        Clé d’accès
        <input
          type="password"
          id="access-key"
          autoComplete="current-password"
          required
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
      </label>
      <button
        className="button primary full"
        disabled={busy || !!connecting || state.loading}
      >
        {busy ? "Connexion…" : "Accéder au carnet"}
        <ArrowRight size={16} />
      </button>
    </form>
  );
  return (
    <main className="private-page">
      <div className="private-brand">
        <span className="monogram" aria-hidden="true">
          {SITE_MONOGRAM}
        </span>
        <span>{SITE_NAME}</span>
      </div>
      <div className="private-intro">
        <span className="eyebrow">CARNET DE RECHERCHE PRIVÉ</span>
        <h1>
          Une recherche.
          <br />
          Toutes ses traces.
        </h1>
        <p>{SITE_DESCRIPTION}</p>
      </div>
      <section className="login-panel" aria-labelledby="login-title">
        <LockKeyhole size={27} />
        <h2 id="login-title">Entrer dans les archives</h2>
        {(error || state.error) && (
          <p role="alert" className="notice error">
            {error || state.error}
          </p>
        )}
        {providers.map((provider) => (
          <AppLink
            className="button primary full"
            href={`/api/auth/${provider}/start`}
            key={provider}
            aria-disabled={!!connecting || busy || undefined}
            aria-busy={connecting === provider || undefined}
            onClick={(event) => {
              // Preserve native navigation, keyboard activation and opening a new tab.
              if (
                event.button ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
                return;
              if (connecting || busy) {
                event.preventDefault();
                return;
              }
              setError("");
              setConnecting(provider);
            }}
          >
            <span>
              {connecting === provider ? "Connexion avec" : "Continuer avec"}{" "}
              {provider === "github" ? "GitHub" : "Google"}
              {connecting === provider ? "…" : ""}
            </span>
            <span className="provider-indicator">
              {connecting === provider ? (
                <span className="link-progress" aria-hidden="true">
                  <span />
                </span>
              ) : (
                <ArrowRight size={16} />
              )}
            </span>
          </AppLink>
        ))}
        {providers.length > 0 && (
          <p className="login-status" role="status">
            {connecting
              ? `Connexion avec ${connecting === "github" ? "GitHub" : "Google"} en cours…`
              : ""}
          </p>
        )}
        {providers.length ? (
          <details className="key-access">
            <summary>Utiliser une clé d’accès</summary>
            {keyForm}
          </details>
        ) : (
          keyForm
        )}
      </section>
      <small>
        Documents et publications accessibles uniquement après authentification.
      </small>
    </main>
  );
}
