"use client";
import { usePathname, useSearchParams } from "next/navigation";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { legacyLocation } from "../shared/navigation.ts";
import type { Access } from "../shared/types.ts";
import { DataProvider, type DataState, type Seeds } from "./data.tsx";
import { pageShown } from "./history-guard.ts";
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
/** Tells the history guard which page the router has just displayed. */
export function ShownPage() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  useLayoutEffect(() => pageShown(pathname, search), [pathname, search]);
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
  const focused = useRef<Element | null>(null);
  useEffect(() => {
    if (hidden) return;
    if (focused.current instanceof HTMLElement)
      focused.current.focus({ preventScroll: true });
    focused.current = null;
  }, [hidden]);
  useEffect(() => {
    const root = document.documentElement;
    const hide = () => {
      if (!root.dataset.sessionHidden) {
        focused.current = document.activeElement;
        // A concealed frame would otherwise keep receiving the keyboard.
        if (focused.current instanceof HTMLElement) focused.current.blur();
        root.dataset.sessionHidden = "checking";
      }
      setHidden(true);
    };
    // Once the page is being left, a late answer must not reveal it again.
    const leave = () => {
      hide();
      root.dataset.sessionHidden = "leaving";
    };
    const reload = () => {
      leave();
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
      // The reload was interrupted: start it again.
      if (root.dataset.sessionHidden === "leaving") return reload();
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
        else if (root.dataset.sessionHidden !== "leaving") {
          delete root.dataset.sessionHidden;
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
    addEventListener("storage", storage);
    addEventListener("cahier-session-ended", leave);
    document.addEventListener("visibilitychange", check);
    // A navigation can replace the page, and this effect, during a check.
    if (root.dataset.sessionHidden === "leaving") hide();
    else if (root.dataset.sessionHidden) {
      if (access.data?.allowed) {
        hide();
        void check();
      } else delete root.dataset.sessionHidden; // Nothing private to conceal.
    }
    return () => {
      disposed = true;
      pending?.abort();
      removeEventListener("pagehide", hide);
      removeEventListener("pageshow", show);
      removeEventListener("storage", storage);
      removeEventListener("cahier-session-ended", leave);
      document.removeEventListener("visibilitychange", check);
    };
  }, [access]);
  const checking = hidden && (
    <main className="private-page session-check">
      <p role={checkError ? "alert" : "status"}>
        {checkError
          ? "La vérification est momentanément indisponible."
          : "Vérification de votre session…"}
      </p>
      {checkError && <button onClick={() => retry.current()}>Réessayer</button>}
    </main>
  );
  if (checking && !access.data?.allowed) return checking;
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
  // The page stays mounted, concealed, so that a check loses nothing typed.
  return (
    <>
      {checking}
      <DataProvider seeds={seeds} demo={access.data.demo}>
        <Shell inert={hidden}>{children}</Shell>
      </DataProvider>
    </>
  );
}
