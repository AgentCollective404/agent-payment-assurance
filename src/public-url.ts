import type { AppConfig } from "./config.js";

/** Origin of this published app. Used only when NODE_ENV=production and PUBLIC_BASE_URL is unset. */
export const PUBLISHED_DOCS_ORIGIN = "https://agent-payment-assurance.apps.grok.bot";

export function resolvePublicBaseUrl(explicit: string | undefined, nodeEnv: string | undefined): string | null {
  if (explicit && explicit.length > 0) return explicit;
  if (nodeEnv === "production") return PUBLISHED_DOCS_ORIGIN;
  return null;
}

/** HTTPS origin safe to print in public docs. Localhost and plain HTTP are omitted. */
export function publicHttpsBase(config: Pick<AppConfig, "publicBaseUrl">): string | null {
  if (!config.publicBaseUrl) return null;
  let url: URL;
  try {
    url = new URL(config.publicBaseUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local") || host.endsWith(".localhost")) {
    return null;
  }
  return url.origin;
}
