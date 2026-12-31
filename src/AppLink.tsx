"use client";
import Link, { useLinkStatus } from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { canonicalHref } from "../shared/navigation.ts";
export function LinkProgress({ children = null }: { children?: ReactNode }) {
  const { pending } = useLinkStatus();
  return pending ? (
    <span
      className="link-progress"
      role="status"
      aria-label="Chargement de la page"
    >
      <span aria-hidden="true" />
    </span>
  ) : (
    children
  );
}
export function AppLink({
  href = "",
  children,
  progress = true,
  scroll,
  onNavigate,
  ...props
}: ComponentProps<"a"> & {
  progress?: boolean;
  scroll?: boolean;
  /** Called when the link opens in this page, not in another tab. */
  onNavigate?: () => void;
}) {
  const target = canonicalHref(href);
  return target.startsWith("/") &&
    !target.startsWith("//") &&
    !target.startsWith("/api/") &&
    !props.target &&
    !props.download ? (
    <Link
      {...props}
      href={target}
      prefetch={false}
      scroll={scroll}
      onNavigate={() => {
        window.dispatchEvent(new Event("cahier:navigate"));
        onNavigate?.();
      }}
    >
      {children}
      {progress && <LinkProgress />}
    </Link>
  ) : (
    <a {...props} href={target}>
      {children}
    </a>
  );
}
