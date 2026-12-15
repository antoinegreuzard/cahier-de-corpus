export function backendOrigin(
  value?: string,
  local = false,
  environment = "",
  previewSubdomain?: string,
): string {
  if (!value) throw new Error("MARIA_BACKEND_URL est requise.");
  const url = new URL(value);
  if (
    environment === "preview" &&
    (!/^https:\/\/lettre-maria-pr-[1-9][0-9]*\.[a-z0-9-]+\.workers\.dev$/.test(
      value,
    ) ||
      (previewSubdomain &&
        !url.hostname.endsWith(`.${previewSubdomain}.workers.dev`)))
  )
    throw new Error("Backend isolé de préproduction requis.");
  if (
    url.origin !== value ||
    url.username ||
    url.password ||
    !(
      (url.protocol === "https:" &&
        url.hostname.endsWith(".workers.dev") &&
        !url.port) ||
      (local &&
        url.protocol === "http:" &&
        ["127.0.0.1", "localhost"].includes(url.hostname))
    )
  )
    throw new Error("Origine Cloudflare (ou API locale explicite) attendue.");
  return url.origin;
}

// The standard local API listens on loopback. Hosted builds require an explicit origin.
export function configuredBackendOrigin(env = process.env): string {
  if (env.CAHIER_BACKEND_URL) {
    if (env.VERCEL_ENV === "preview")
      return backendOrigin(env.CAHIER_BACKEND_URL, false, "preview");
    const url = URL.parse(env.CAHIER_BACKEND_URL);
    if (
      !url ||
      url.protocol !== "https:" ||
      url.origin !== env.CAHIER_BACKEND_URL
    )
      throw new Error("CAHIER_BACKEND_URL doit être une origine HTTPS.");
    return url.origin;
  }
  const localDefault = !env.VERCEL && !env.MARIA_BACKEND_URL;
  const value = localDefault
    ? `http://127.0.0.1:${env.API_PORT || 3001}`
    : env.MARIA_BACKEND_URL;
  return backendOrigin(
    value,
    !env.VERCEL && (localDefault || env.MARIA_LOCAL_BACKEND === "true"),
    env.VERCEL_ENV,
  );
}
