"use client";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useEffect, useRef, useState } from "react";

import {
  ArrowUpRight,
  BookOpen,
  Clock3,
  FileText,
  FolderTree,
  History,
  LogOut,
  Menu,
  Newspaper,
  Settings2,
  X,
} from "lucide-react";

import { usePathname } from "next/navigation";
import { SITE_MONOGRAM, SITE_NAME } from "../shared/branding.ts";
import { AppLink, LinkProgress } from "./AppLink.tsx";
import { logout, usePublicDemo, useRefresh, useStaleData } from "./data.tsx";
import { errorMessage } from "../shared/errors.ts";
export function Shell({
  inert = false,
  children,
}: {
  inert?: boolean;
  children: ReactNode;
}) {
  const demo = usePublicDemo();
  const stale = useStaleData();
  const { changed } = useRefresh();
  const [menuOpen, setMenuOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const menuButton = useRef<HTMLButtonElement>(null);
  const page = usePathname();
  useEffect(() => {
    // A concealed page cannot take the focus: wait for the session check.
    if (inert || document.documentElement.dataset.sessionHidden) return;
    const [from, to] =
      sessionStorage.getItem("cahier-focus-main")?.split(" ") || [];
    // The page being left can run this again before the navigation ends.
    if (!to || page === from) return;
    sessionStorage.removeItem("cahier-focus-main");
    if (page === to)
      document.getElementById("main")?.focus({ preventScroll: true });
  }, [page, inert]);
  const navigation: [string, LucideIcon, string][] = [
    ["/", BookOpen, "Vue d’ensemble"],
    ["/documents", FileText, "Les documents"],
    ["/corpus", FolderTree, "Tout le corpus"],
    ["/historique", History, "L’historique"],
    ["/journal", Newspaper, "Le journal"],
  ];
  return (
    <div className="app" inert={inert}>
      <AppLink
        className="skip"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("main")?.focus();
        }}
      >
        Aller au contenu
      </AppLink>
      <aside
        className="sidebar"
        onKeyDown={(event) => {
          if (event.key === "Escape" && menuOpen) {
            setMenuOpen(false);
            menuButton.current?.focus();
          }
        }}
      >
        <div className="sidebar-heading">
          <AppLink href="/" className="brand" progress={false}>
            <span className="monogram" aria-hidden="true">
              {SITE_MONOGRAM}
            </span>
            <span>
              {SITE_NAME}
              <small>
                {demo ? "DÉMO · LECTURE SEULE" : "ARCHIVES PRIVÉES"}
              </small>
            </span>
          </AppLink>
          <button
            ref={menuButton}
            className="menu-toggle"
            aria-expanded={menuOpen}
            aria-controls="main-navigation"
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? <X size={20} /> : <Menu size={20} />}
            {menuOpen ? "Fermer" : "Menu"}
          </button>
        </div>
        <div className="sidebar-label">EXPLORER LE PROJET</div>
        <nav
          id="main-navigation"
          aria-label="Navigation principale"
          data-open={menuOpen}
        >
          {navigation.map(([href, Icon, label]) => (
            <AppLink
              key={href}
              href={href}
              progress={false}
              aria-current={
                (href === "/" ? page === "/" : page.startsWith(href))
                  ? "page"
                  : undefined
              }
              onClick={(event) => {
                if (
                  event.button ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return;
                if (menuOpen) {
                  sessionStorage.setItem(
                    "cahier-focus-main",
                    `${page} ${href}`,
                  );
                  // Keep the pending link visible until the new page replaces this shell.
                  if (page === href) {
                    setMenuOpen(false);
                    sessionStorage.removeItem("cahier-focus-main");
                    document.getElementById("main")?.focus();
                  }
                }
              }}
              className={
                (href === "/" ? page === "/" : page.startsWith(href))
                  ? "active"
                  : ""
              }
            >
              <Icon size={19} strokeWidth={1.5} />
              <span>{label}</span>
              <span className="nav-indicator">
                <LinkProgress>
                  {(href === "/" ? page === "/" : page.startsWith(href)) && (
                    <span className="nav-dot" aria-hidden="true" />
                  )}
                </LinkProgress>
              </span>
            </AppLink>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="schedule-small">
            <Clock3 size={18} />
            <div>
              Le rendez-vous quotidien
              <strong>
                20:00 <span>· Paris</span>
              </strong>
            </div>
          </div>
          <p>
            Les traces d’une recherche,
            <br />
            conservées et mises en perspective.
          </p>
          {!demo && (
            <AppLink
              className={
                page === "/administration"
                  ? "admin-link selected"
                  : "admin-link"
              }
              href="/administration"
              progress={false}
            >
              <Settings2 size={16} />
              Gérer les archives
              <span className="nav-indicator">
                <LinkProgress>
                  <ArrowUpRight size={15} />
                </LinkProgress>
              </span>
            </AppLink>
          )}
        </div>
      </aside>
      <main id="main" tabIndex={-1}>
        <header className="topbar">
          <span>ARCHIVES & RECHERCHE</span>
          <span className="topbar-right">
            {!demo && (
              <button
                className="icon-button"
                aria-label="Fermer la session"
                disabled={leaving}
                onClick={async () => {
                  setLeaving(true);
                  setLogoutError("");
                  try {
                    await logout();
                  } catch (error) {
                    setLogoutError(errorMessage(error));
                  } finally {
                    setLeaving(false);
                  }
                }}
              >
                <LogOut size={15} />
              </button>
            )}
            <span className="live-dot" />
            Journal de recherche{" "}
            {!demo && (
              <AppLink
                href="/administration"
                title="Administration"
                aria-label="Administration"
              >
                <Settings2 size={16} />
              </AppLink>
            )}
          </span>
        </header>
        <div className="content">
          {logoutError && (
            <p className="notice error" role="alert">
              {logoutError}
            </p>
          )}
          <div role="status">
            {stale && (
              <p className="notice stale">
                Actualisation impossible. Les dernières données reçues restent
                affichées.{" "}
                <button type="button" onClick={changed}>
                  Réessayer
                </button>
              </p>
            )}
          </div>
          {children}
        </div>
        <footer>
          <span>
            {SITE_NAME} <span className="footer-dot">·</span> Archives de
            recherche
          </span>
          <span>Les hypothèses restent des hypothèses.</span>
        </footer>
      </main>
    </div>
  );
}
