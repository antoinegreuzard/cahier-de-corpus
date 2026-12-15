"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { legacyLocation } from "../shared/navigation.ts";
import type { Access } from "../shared/types.ts";
import { DataProvider, type DataState, type Seeds } from "./data.tsx";
import { PrivateGate } from "./PrivateGate.tsx";
import { Shell } from "./Shell.tsx";
export function LegacyNavigation() {
  useEffect(() => {
    const convert = () => {
      const path = legacyLocation(location.hash);
      if (path) location.replace(location.origin + path);
    };
    convert();
    addEventListener("hashchange", convert);
    return () => removeEventListener("hashchange", convert);
  }, []);
  return null;
}
export function SessionBoundary({
  access,
  seeds,
  authError,
  children,
}: {
  access: DataState<Access>;
  seeds: Seeds;
  authError: boolean;
  children: ReactNode;
}) {
  const [hidden, setHidden] = useState(false);
  const [checkError, setCheckError] = useState(false);
  const retry = useRef<() => void>(() => {});
  useEffect(() => {
    const hide = () => {
      document.documentElement.dataset.sessionHidden = "true";
      setHidden(true);
    };
    const reload = () => {
      hide();
      location.reload();
    };
    const show = (e: PageTransitionEvent) => {
      if (e.persisted) reload();
    };
    const storage = (e: StorageEvent) => {
      if (e.key === "cahier-logout") reload();
    };
    let pending: AbortController | undefined;
    let disposed = false;
    const check = async () => {
      if (document.visibilityState !== "visible") {
        pending?.abort();
        pending = undefined;
        return;
      }
      if (!access.data?.allowed || pending) return;
      const controller = new AbortController();
      pending = controller;
      hide();
      setCheckError(false);
      try {
        const response = await fetch("/api/access", {
          cache: "no-store",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(15000),
          ]),
        });
        if (!response.ok)
          throw new Error("Session temporairement indisponible");
        const current: Access = await response.json();
        if (typeof current.allowed !== "boolean")
          throw new Error("Réponse invalide");
        if (disposed || controller.signal.aborted) return;
        if (!current.allowed || current.role !== access.data.role) reload();
        else {
          delete document.documentElement.dataset.sessionHidden;
          setHidden(false);
        }
      } catch {
        if (!disposed && !controller.signal.aborted) setCheckError(true);
      } finally {
        if (pending === controller) pending = undefined;
      }
    };
    retry.current = () => {
      void check();
    };
    addEventListener("pagehide", hide);
    addEventListener("pageshow", show);
    addEventListener("popstate", reload);
    addEventListener("storage", storage);
    addEventListener("cahier-session-ended", hide);
    document.addEventListener("visibilitychange", check);
    return () => {
      disposed = true;
      pending?.abort();
      removeEventListener("pagehide", hide);
      removeEventListener("pageshow", show);
      removeEventListener("popstate", reload);
      removeEventListener("storage", storage);
      removeEventListener("cahier-session-ended", hide);
      document.removeEventListener("visibilitychange", check);
    };
  }, [access]);
  if (hidden)
    return (
      <main className="private-page">
        <p role={checkError ? "alert" : "status"}>
          {checkError
            ? "La vérification est momentanément indisponible."
            : "Vérification de votre session…"}
        </p>
        {checkError && (
          <button onClick={() => retry.current()}>Réessayer</button>
        )}
      </main>
    );
  if (access.error || !access.data)
    return (
      <main className="private-page">
        <p role="alert">Impossible de vérifier votre session.</p>
        <button onClick={() => location.reload()}>Réessayer</button>
      </main>
    );
  if (!access.data.allowed)
    return (
      <PrivateGate
        state={access}
        authError={authError}
        granted={() => location.reload()}
      />
    );
  return (
    <DataProvider seeds={seeds} demo={access.data.demo}>
      <Shell>{children}</Shell>
    </DataProvider>
  );
}
