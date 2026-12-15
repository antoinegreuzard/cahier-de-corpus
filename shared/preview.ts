export const PREVIEW_BYTES = 50 * 1024 * 1024;
export const PREVIEW_MAX = 3;
export const previewName = (id: string) => {
  if (!/^[1-9][0-9]{0,8}$/.test(id)) throw new Error("Numéro de PR invalide.");
  return `cahier-de-corpus-pr-${id}`;
};
export function previewOrigin(
  value: string,
  teamSlug?: string,
  projectSlug = "cahier-de-corpus",
) {
  const url = new URL(value);
  const prefix = `${projectSlug}-`;
  if (
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(projectSlug) ||
    url.origin !== value ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !url.hostname.startsWith(prefix) ||
    !/^[a-z0-9-]+-[a-z0-9-]+\.vercel\.app$/.test(
      url.hostname.slice(prefix.length),
    ) ||
    (teamSlug && !url.hostname.endsWith(`-${teamSlug}.vercel.app`))
  )
    throw new Error("Origine Preview invalide.");
  return value;
}
