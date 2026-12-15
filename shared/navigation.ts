const route =
  /^\/(?:$|\?|documents(?:[/?#]|$)|corpus(?:[?#]|$)|historique(?:[?#]|$)|journal(?:[?#]|$)|administration(?:[?#]|$))/;
const internalOrigin = "https://cahier.invalid";
const configuredOrigins = [
  process.env.NEXT_PUBLIC_CAHIER_APP_ORIGIN,
  ...(process.env.NEXT_PUBLIC_CAHIER_LINK_ORIGINS || "").split(","),
].map((origin) => origin?.trim());
/** Only recognized application links may navigate out of a sandboxed atlas. */
export function applicationHref(
  href: string,
  origins: readonly (string | undefined)[] = configuredOrigins,
): string | null {
  let candidate = href;
  if (/^https?:/i.test(href)) {
    try {
      const url = new URL(href);
      if (!origins.includes(url.origin) || url.username || url.password)
        return null;
      candidate = url.pathname + url.search + url.hash;
    } catch {
      return null;
    }
  }
  if (candidate.startsWith("/#/")) candidate = candidate.slice(2);
  else if (candidate.startsWith("#/")) candidate = candidate.slice(1);
  if (!route.test(candidate) || candidate.includes("\\")) return null;
  try {
    const url = new URL(candidate, internalOrigin);
    // URL normalization must not turn an application link into an API route.
    if (
      url.origin !== internalOrigin ||
      url.pathname !== candidate.split(/[?#]/)[0]
    )
      return null;
    return candidate;
  } catch {
    return null;
  }
}
export function canonicalHref(href: string): string {
  return applicationHref(href) || href;
}
/** Preserve opaque identifiers, query ordering, encoded paths and fragments. */
export function legacyLocation(hash: string): string | null {
  return hash.startsWith("#/") ? applicationHref(hash) : null;
}
