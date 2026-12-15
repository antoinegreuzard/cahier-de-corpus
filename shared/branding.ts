export function configuredSiteName(value?: string) {
  const name = value?.trim().replace(/\s+/gu, " ");
  return name && name.length <= 80 ? name : "Cahier de corpus";
}

export const SITE_NAME = configuredSiteName(
  process.env.NEXT_PUBLIC_CAHIER_NAME,
);
export const SITE_MONOGRAM = "c.";
export const SITE_DESCRIPTION =
  "Un espace privé pour consulter des sources, conserver leurs versions et suivre les publications.";

export const FILE_IMPORT_ORIGIN = "Import de fichiers";
// Previously stored document fingerprints include this exact provenance.
export const LEGACY_LIBRARY_IMPORT_ORIGIN = "Librairie · Lettre Maria";
