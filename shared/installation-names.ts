export function installationEnvName(name: string, previousPrefix: string) {
  if (!/^[A-Z][A-Z0-9_]{0,62}$/.test(previousPrefix))
    throw new Error(
      "Le préfixe précédent doit être un identifiant en majuscules.",
    );
  const publicPrefix = `NEXT_PUBLIC_${previousPrefix}_`;
  const privatePrefix = `${previousPrefix}_`;
  if (name.startsWith(publicPrefix))
    return `NEXT_PUBLIC_CAHIER_${name.slice(publicPrefix.length)}`;
  if (name.startsWith(privatePrefix))
    return `CAHIER_${name.slice(privatePrefix.length)}`;
  return name;
}

export function previousInstallationNamespace(value?: string) {
  const name = value?.trim().toLowerCase();
  return name && name !== "cahier" && /^[a-z][a-z0-9_-]{0,62}$/.test(name)
    ? name
    : undefined;
}
