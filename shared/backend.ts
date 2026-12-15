function loopbackHttpOrigin(url: URL) {
  return (
    url.protocol === "http:" &&
    ["127.0.0.1", "localhost"].includes(url.hostname)
  );
}

export function backendOrigin(
  value?: string,
  local = false,
  environment = "",
  previewSubdomain?: string,
): string {
  if (!value) throw new Error("CAHIER_BACKEND_URL est requise.");
  const url = new URL(value);
  if (
    environment === "preview" &&
    (!/^https:\/\/cahier-de-corpus-pr-[1-9][0-9]*\.[a-z0-9-]+\.workers\.dev$/.test(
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
      (local && loopbackHttpOrigin(url))
    )
  )
    throw new Error("Origine Cloudflare (ou API locale explicite) attendue.");
  return url.origin;
}

// The standard local API listens on loopback. Hosted builds require an explicit origin.
export function configuredBackendOrigin(
  env: Record<string, string | undefined> = process.env,
): string {
  const { CAHIER_BACKEND_URL: value, VERCEL, VERCEL_ENV } = env;
  if (VERCEL_ENV === "preview") return backendOrigin(value, false, "preview");
  if (!value) {
    if (VERCEL) throw new Error("CAHIER_BACKEND_URL est requise.");
    return backendOrigin(`http://127.0.0.1:${env.API_PORT || 3001}`, true);
  }
  const local = !VERCEL && env.CAHIER_LOCAL_BACKEND === "true";
  const url = URL.parse(value);
  if (
    !url ||
    url.origin !== value ||
    (url.protocol !== "https:" && !(local && loopbackHttpOrigin(url)))
  )
    throw new Error("CAHIER_BACKEND_URL doit être une origine HTTPS.");
  return url.origin;
}
