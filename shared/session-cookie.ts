import { previousInstallationNamespace } from "./installation-names.ts";

export const SESSION_COOKIE_NAME = "cahier_session";

export function sessionCookieNames(previousNamespace?: string) {
  const previous = previousInstallationNamespace(previousNamespace);
  return previous
    ? [SESSION_COOKIE_NAME, `${previous}_session`]
    : [SESSION_COOKIE_NAME];
}

export function sessionCookieValues(
  header: string | null | undefined,
  names: readonly string[],
) {
  const parts = (header || "").split(";").map((part) => part.trim());
  return names.flatMap((name) => {
    const prefix = `${name}=`;
    const part = parts.find((value) => value.startsWith(prefix));
    const id = part?.slice(prefix.length);
    return id ? [id] : [];
  });
}
