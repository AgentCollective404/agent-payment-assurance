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
const TLS_NAMES = new Set(["TLSError", "CertificateError"]);
const TIMEOUT_NAMES = new Set(["TimeoutError", "AbortError"]);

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
  const identity = errorIdentity(error);
  if (identity.codes.some((code) => TLS_CODES.has(code)) || identity.names.some((name) => TLS_NAMES.has(name))) {
    return "tls_error";
  }
  if (identity.codes.some((code) => DNS_CODES.has(code))) return "dns_failed";
  if (
    identity.codes.some((code) => TIMEOUT_CODES.has(code)) ||
    identity.names.some((name) => TIMEOUT_NAMES.has(name))
  ) {
    return "timeout";
  }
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

function errorIdentity(error: unknown, depth = 0): { codes: string[]; names: string[] } {
  const codes: string[] = [];
  const names: string[] = [];
  collectIdentity(error, depth, codes, names);
  return { codes, names };
}

function collectIdentity(error: unknown, depth: number, codes: string[], names: string[]): void {
  if (depth > 6 || error == null || typeof error !== "object") return;
  const record = error as { name?: unknown; code?: unknown; cause?: unknown; errors?: unknown };
  if (typeof record.code === "string") codes.push(record.code);
  if (typeof record.name === "string") names.push(record.name);
  if (error instanceof SsrfError) codes.push(error.code);
  collectIdentity(record.cause, depth + 1, codes, names);
  if (Array.isArray(record.errors)) {
    for (const nested of record.errors.slice(0, 8)) collectIdentity(nested, depth + 1, codes, names);
  }
}
