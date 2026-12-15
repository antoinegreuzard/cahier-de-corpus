import { env } from "cloudflare:workers";

type BackendBindings = { CAHIER_BACKEND?: Fetcher };

export function backendService() {
  return (env as Cloudflare.Env & BackendBindings).CAHIER_BACKEND;
}

export const fetchBackend: typeof fetch = (input, init) =>
  backendService()?.fetch(input, init) ?? fetch(input, init);
