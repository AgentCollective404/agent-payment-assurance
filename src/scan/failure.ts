import { SsrfError } from "../http/errors.js";

export type CheckFailureReason = "dns_failed" | "timeout" | "tls_error" | "unreachable";

export const PUBLIC_URL_EXAMPLE = "https://merchant.example/paid";
export const PUBLIC_URL_HINT = `Send a valid public HTTPS URL, for example ${PUBLIC_URL_EXAMPLE}.`;

const POLICY_CODES = new Set([
  "url_invalid",
  "url_credentials",
  "url_scheme",
  "url_host",
  "host_blocked",
  "ip_blocked",
  "method_blocked",
  "body_not_allowed",
  "credentials_blocked",
  "body_too_large",
  "redirect_invalid",
  "redirect_limit",
]);

const DNS_CODES = new Set(["dns_failed", "dns_empty", "ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "EAI_NODATA", "EAI_NONAME"]);
const TIMEOUT_CODES = new Set([
  "timeout",
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "ABORT_ERR",
]);
const TLS_CODES = new Set([
  "tls_error",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_UNTRUSTED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "HOSTNAME_MISMATCH",
  "EPROTO",
  "ERR_SSL_WRONG_VERSION_NUMBER",
  "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION",
]);

export class CheckFailedError extends Error {
  readonly reason: CheckFailureReason;

  constructor(reason: CheckFailureReason, detail: string) {
    super(detail);
    this.name = "CheckFailedError";
    this.reason = reason;
  }
}

export function isPolicyBlock(error: unknown): boolean {
  return error instanceof SsrfError && POLICY_CODES.has(error.code);
}

export function classifyFetchFailure(error: unknown): CheckFailureReason {
  if (error instanceof CheckFailedError) return error.reason;
  const tokens = errorTokens(error);
  if (tokens.some((token) => DNS_CODES.has(token) || /dns|ENOTFOUND|EAI_/i.test(token))) return "dns_failed";
  if (tokens.some((token) => TIMEOUT_CODES.has(token) || /timeout|timed out|aborted/i.test(token))) return "timeout";
  if (tokens.some((token) => TLS_CODES.has(token) || /tls|ssl|certificate|cert_/i.test(token))) return "tls_error";
  return "unreachable";
}

export function failureDetail(reason: CheckFailureReason): string {
  if (reason === "dns_failed") return "The host name could not be resolved.";
  if (reason === "timeout") return "The connection or response timed out.";
  if (reason === "tls_error") return "The TLS handshake failed.";
  return "The site could not be reached.";
}

export function toCheckFailed(error: unknown): CheckFailedError {
  if (error instanceof CheckFailedError) return error;
  const reason = classifyFetchFailure(error);
  return new CheckFailedError(reason, failureDetail(reason));
}

function errorTokens(error: unknown, depth = 0): string[] {
  if (depth > 6 || error == null) return [];
  if (typeof error === "string") return [error];
  if (typeof error !== "object") return [String(error)];
  const record = error as { name?: unknown; message?: unknown; code?: unknown; cause?: unknown; errors?: unknown };
  const tokens: string[] = [];
  if (typeof record.name === "string") tokens.push(record.name);
  if (typeof record.message === "string") tokens.push(record.message);
  if (typeof record.code === "string") tokens.push(record.code);
  if (error instanceof SsrfError) tokens.push(error.code);
  tokens.push(...errorTokens(record.cause, depth + 1));
  if (Array.isArray(record.errors)) {
    for (const nested of record.errors.slice(0, 8)) tokens.push(...errorTokens(nested, depth + 1));
  }
  return tokens;
}
