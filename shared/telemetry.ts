export const PUBLIC_ORIGIN = process.env.NEXT_PUBLIC_CAHIER_APP_ORIGIN || "";
// Allowlist coarse routes; never send document IDs, paths, searches or fragments.
export function telemetryUrl(
  value: string,
  origin = PUBLIC_ORIGIN,
): string | null {
  try {
    const url = new URL(value);
    if (
      url.origin !== origin ||
      url.protocol !== "https:" ||
      url.username ||
      url.password
    )
      return null;
    let path = url.pathname;
    if (/^\/documents\/[^/]+\/?$/.test(path)) path = "/documents/lecture";
    if (
      ![
        "/",
        "/documents",
        "/documents/lecture",
        "/corpus",
        "/historique",
        "/journal",
      ].includes(path)
    )
      return null;
    if (url.searchParams.has("auth_error")) return null;
    return origin + path;
  } catch {
    return null;
  }
}
export function telemetryEvent<T extends { url: string; route?: string }>(
  event: T,
  origin = PUBLIC_ORIGIN,
): T | null {
  const url = telemetryUrl(event.url, origin);
  return url
    ? {
        ...event,
        url,
        ...("route" in event ? { route: new URL(url).pathname } : {}),
      }
    : null;
}
