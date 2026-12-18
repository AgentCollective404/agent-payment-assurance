export class HttpError extends Error {
  readonly status: number;
  readonly title: string;
  readonly extra: Record<string, unknown>;

  constructor(status: number, title: string, detail: string, extra: Record<string, unknown> = {}) {
    super(detail);
    this.name = "HttpError";
    this.status = status;
    this.title = title;
    this.extra = extra;
  }
}

export class ProviderDisabledError extends Error {
  readonly providerId: string;

  constructor(providerId: string) {
    super(
      `The ${providerId} payment adapter is a disabled stub. This build does not call that provider and does not move bitcoin.`,
    );
    this.name = "ProviderDisabledError";
    this.providerId = providerId;
  }
}

export class SsrfError extends Error {
  readonly code: string;

  constructor(code: string, detail: string) {
    super(detail);
    this.name = "SsrfError";
    this.code = code;
  }
}

export type Problem = {
  type: "about:blank";
  title: string;
  status: number;
  detail: string;
  [key: string]: unknown;
};

export function problem(
  status: number,
  title: string,
  detail: string,
  extra: Record<string, unknown> = {},
): Problem {
  return { type: "about:blank", title, status, detail, ...extra };
}

const SECRET_KEYS = new Set([
  "seed",
  "mnemonic",
  "wallet_seed",
  "private_key",
  "secret_key",
  "xprv",
  "node_seed",
]);

export function containsWalletSecret(value: unknown, depth = 0): boolean {
  if (depth > 6 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => containsWalletSecret(item, depth + 1));
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_KEYS.has(key.toLowerCase())) return true;
    if (containsWalletSecret(child, depth + 1)) return true;
  }
  return false;
}
