import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { configuredBackendOrigin } from "../shared/backend.ts";
import { sessionCookieNames } from "../shared/session-cookie.ts";
import type { DataState } from "../src/data.tsx";
import { fetchBackend } from "./backend-transport.ts";
// React cache is request-scoped in a Server Component. No unstable_cache/use cache.
export const backend = cache(async <T>(path: string): Promise<DataState<T>> => {
  try {
    if (!path.startsWith("/api/") || path.startsWith("//"))
      throw new Error("API path");
    const origin = configuredBackendOrigin();
    const requestCookies = await cookies();
    const cookie = sessionCookieNames(process.env.CAHIER_PREVIOUS_NAMESPACE)
      .map((name) => requestCookies.get(name))
      .find((entry) => entry?.value);
    const response = await fetchBackend(new URL(path, origin), {
      cache: "no-store",
      redirect: "error",
      headers: cookie
        ? { Cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}` }
        : {},
      signal: AbortSignal.timeout(15000),
    });
    const result = await response.json();
    return response.ok
      ? { loading: false, data: result, error: "" }
      : {
          loading: false,
          data: null,
          error: result.error || "Chargement indisponible.",
        };
  } catch {
    return {
      loading: false,
      data: null,
      error: "Le service des archives est momentanément indisponible.",
    };
  }
});
