import { lookup } from "node:dns/promises";
import tls from "node:tls";
import { Agent, request } from "undici";
import { SsrfError } from "../http/errors.js";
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
};

export type ChallengeFetcher = (url: string) => Promise<FetchedChallenge>;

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

  return async (rawUrl: string): Promise<FetchedChallenge> => {
    const started = Date.now();
    let current = assertPublicHttpUrl(rawUrl).toString();
    for (let hop = 0; hop < 4; hop += 1) {
      assertPublicHttpUrl(current);
      const response = await request(current, {
        method: "GET",
        dispatcher,
        signal: AbortSignal.timeout(options.timeoutMs),
        headers: {
          accept: "*/*",
          "user-agent": "agent-payment-assurance-scan/4.0",
        },
      });
      const location = response.headers.location;
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        await response.body.dump();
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
      };
    }
    throw new SsrfError("redirect_limit", "The URL redirected too many times.");
  };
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
