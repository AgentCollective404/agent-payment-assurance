import { lookup } from "node:dns/promises";
import tls from "node:tls";
import { Agent, request } from "undici";
import { SsrfError } from "../http/errors.js";
import { isPolicyBlock, toCheckFailed } from "./failure.js";
import { assertPublicHttpUrl, classifyIp } from "./ssrf.js";

export type TlsInfo = {
  used: boolean;
  certificate_valid: boolean | null;
  valid_to: string | null;
  valid_from: string | null;
  error: string | null;
};

export type FetchedChallenge = {
  url: string;
  finalUrl: string;
  status: number;
  headers: Record<string, string>;
  body: string;
  truncated: boolean;
  latencyMs: number;
  tls: TlsInfo;
  method?: ProbeMethod;
};

export type ProbeMethod = "GET" | "HEAD" | "POST";

export type ProbeRequest = {
  method?: ProbeMethod;
  json?: unknown;
};

export type ChallengeFetcher = (url: string, probe?: ProbeRequest) => Promise<FetchedChallenge>;

export const PROBE_BODY_LIMIT = 4096;

const CREDENTIAL_KEYS = new Set([
  "authorization",
  "cookie",
  "setcookie",
  "apikey",
  "api_key",
  "xapikey",
  "payment",
  "payment-signature",
  "x-payment",
  "proxy-authorization",
]);

export function normalizeProbe(probe: ProbeRequest | undefined): { method: ProbeMethod; body: string | null } {
  const method = probe?.method ?? "GET";
  if (method !== "GET" && method !== "HEAD" && method !== "POST") {
    throw new SsrfError("method_blocked", "Only GET, HEAD, and POST can be used for a free check.");
  }
  if (probe?.json === undefined) return { method, body: null };
  if (method !== "POST") {
    throw new SsrfError("body_not_allowed", "A JSON body is accepted only with POST.");
  }
  if (containsCredentialKey(probe.json)) {
    throw new SsrfError("credentials_blocked", "Caller credentials are not accepted or forwarded.");
  }
  const body = JSON.stringify(probe.json);
  if (Buffer.byteLength(body, "utf8") > PROBE_BODY_LIMIT) {
    throw new SsrfError("body_too_large", `The JSON body is larger than ${PROBE_BODY_LIMIT} bytes.`);
  }
  return { method, body };
}

function containsCredentialKey(value: unknown, depth = 0): boolean {
  if (depth > 6 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => containsCredentialKey(item, depth + 1));
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (CREDENTIAL_KEYS.has(key.toLowerCase()) || CREDENTIAL_KEYS.has(normalized)) return true;
    if (containsCredentialKey(child, depth + 1)) return true;
  }
  return false;
}

type LookupOptions = {
  all?: boolean;
};

type LookupCallback = (err: Error | null, address: string | { address: string; family: number }[], family?: number) => void;

function blockedLookup(hostname: string, options: LookupOptions, callback: LookupCallback): void {
  lookup(hostname, { all: true, verbatim: true })
    .then((addresses) => {
      if (addresses.length === 0) {
        callback(new SsrfError("dns_empty", "The host did not resolve."), "", 4);
        return;
      }
      for (const address of addresses) {
        if (classifyIp(address.address) === "blocked") {
          callback(new SsrfError("ip_blocked", "The host resolves to a blocked address."), "", 4);
          return;
        }
      }
      const first = addresses[0];
      if (!first) {
        callback(new SsrfError("dns_empty", "The host did not resolve."), "", 4);
        return;
      }
      if (options.all) {
        callback(
          null,
          addresses.map((address) => ({ address: address.address, family: address.family })),
        );
        return;
      }
      callback(null, first.address, first.family);
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "DNS lookup failed.";
      callback(new SsrfError("dns_failed", message), "", 4);
    });
}

export function createSafeFetcher(options: { timeoutMs: number; maxBytes: number }): ChallengeFetcher {
  const dispatcher = new Agent({
    connect: {
      timeout: options.timeoutMs,
      lookup: blockedLookup,
    },
    headersTimeout: options.timeoutMs,
    bodyTimeout: options.timeoutMs,
  });

  return async (rawUrl: string, probe?: ProbeRequest): Promise<FetchedChallenge> => {
    try {
      return await fetchChallenge(rawUrl, probe);
    } catch (error) {
      if (isPolicyBlock(error)) throw error;
      if (error instanceof SsrfError && error.code !== "dns_failed" && error.code !== "dns_empty") throw error;
      throw toCheckFailed(error);
    }
  };

  async function fetchChallenge(rawUrl: string, probe?: ProbeRequest): Promise<FetchedChallenge> {
    const started = Date.now();
    const prepared = normalizeProbe(probe);
    let current = assertPublicHttpUrl(rawUrl).toString();
    for (let hop = 0; hop < 4; hop += 1) {
      assertPublicHttpUrl(current);
      const response = await request(current, {
        method: prepared.method,
        dispatcher,
        signal: AbortSignal.timeout(options.timeoutMs),
        headers: {
          accept: "*/*",
          "user-agent": "agent-payment-assurance-scan/4.0",
          ...(prepared.body ? { "content-type": "application/json" } : {}),
        },
        ...(prepared.body ? { body: prepared.body } : {}),
      });
      const location = response.headers.location;
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        await response.body.dump();
        if (prepared.method === "POST") {
          return {
            url: rawUrl,
            finalUrl: current,
            status: response.statusCode,
            headers: { location: Array.isArray(location) ? location.join(", ") : String(location ?? "") },
            body: "",
            truncated: false,
            latencyMs: Date.now() - started,
            tls: { used: current.startsWith("https:"), certificate_valid: null, valid_to: null, valid_from: null, error: null },
            method: prepared.method,
          };
        }
        const loc = Array.isArray(location) ? location[0] : location;
        if (!loc) throw new SsrfError("redirect_invalid", "Redirect had no Location header.");
        current = new URL(loc, current).toString();
        continue;
      }
      const { text, truncated } = await readLimited(response.body, options.maxBytes);
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(response.headers)) {
        if (value === undefined) continue;
        headers[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
      }
      const finalUrl = current;
      const tlsInfo = finalUrl.startsWith("https:")
        ? await inspectTls(finalUrl, options.timeoutMs)
        : { used: false, certificate_valid: null, valid_to: null, valid_from: null, error: null };
      return {
        url: rawUrl,
        finalUrl,
        status: response.statusCode,
        headers,
        body: text,
        truncated,
        latencyMs: Date.now() - started,
        tls: tlsInfo,
        method: prepared.method,
      };
    }
    throw new SsrfError("redirect_limit", "The URL redirected too many times.");
  }
}

async function readLimited(
  body: AsyncIterable<Uint8Array>,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  for await (const chunk of body) {
    const buf = Buffer.from(chunk);
    if (size + buf.length > maxBytes) {
      chunks.push(buf.subarray(0, maxBytes - size));
      truncated = true;
      break;
    }
    chunks.push(buf);
    size += buf.length;
  }
  return { text: Buffer.concat(chunks).toString("utf8"), truncated };
}

async function inspectTls(finalUrl: string, timeoutMs: number): Promise<TlsInfo> {
  const url = new URL(finalUrl);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  let address = hostname;
  if (!hostname.includes(":") && !/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) {
    try {
      const resolved = await lookup(hostname, { all: true, verbatim: true });
      if (resolved.some((item) => classifyIp(item.address) === "blocked") || !resolved[0]) {
        return {
          used: true,
          certificate_valid: null,
          valid_to: null,
          valid_from: null,
          error: "Certificate was not read because the host resolves to a blocked address.",
        };
      }
      address = resolved[0].address;
    } catch {
      return {
        used: true,
        certificate_valid: null,
        valid_to: null,
        valid_from: null,
        error: "Certificate was not read because DNS lookup failed.",
      };
    }
  } else if (classifyIp(hostname) === "blocked") {
    return {
      used: true,
      certificate_valid: null,
      valid_to: null,
      valid_from: null,
      error: "Certificate was not read because the address is blocked.",
    };
  }
  return new Promise((resolve) => {
    const socket = tls.connect({
      host: address,
      port: url.port ? Number(url.port) : 443,
      servername: hostname,
      timeout: timeoutMs,
    });
    const finish = (info: TlsInfo): void => {
      socket.destroy();
      resolve(info);
    };
    socket.once("secureConnect", () => {
      const cert = socket.getPeerCertificate();
      if (!cert || Object.keys(cert).length === 0) {
        finish({
          used: true,
          certificate_valid: null,
          valid_to: null,
          valid_from: null,
          error: "The server did not present a certificate.",
        });
        return;
      }
      const validTo = cert.valid_to ? new Date(cert.valid_to).toISOString() : null;
      const validFrom = cert.valid_from ? new Date(cert.valid_from).toISOString() : null;
      const now = Date.now();
      const upper = cert.valid_to ? new Date(cert.valid_to).getTime() : Number.NaN;
      const lower = cert.valid_from ? new Date(cert.valid_from).getTime() : Number.NaN;
      const certificateValid = Number.isFinite(upper) && Number.isFinite(lower) && now >= lower && now <= upper;
      finish({
        used: true,
        certificate_valid: certificateValid,
        valid_to: validTo,
        valid_from: validFrom,
        error: null,
      });
    });
    socket.once("error", () => {
      finish({
        used: true,
        certificate_valid: null,
        valid_to: null,
        valid_from: null,
        error: "The TLS handshake failed.",
      });
    });
    socket.once("timeout", () => {
      finish({
        used: true,
        certificate_valid: null,
        valid_to: null,
        valid_from: null,
        error: "The TLS handshake timed out.",
      });
    });
  });
}
