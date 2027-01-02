import { isIP } from "node:net";
import { SsrfError } from "../http/errors.js";
import { PUBLIC_URL_HINT } from "./failure.js";

const BLOCKED_HOSTS = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata.internal",
  "metadata",
  "instance-data",
  "host.docker.internal",
]);

export function assertPublicHttpUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SsrfError("url_invalid", `The URL could not be parsed. ${PUBLIC_URL_HINT}`);
  }
  if (url.username || url.password) {
    throw new SsrfError("url_credentials", "URLs with userinfo are not scanned.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SsrfError("url_scheme", `Only http and https URLs can be scanned. ${PUBLIC_URL_HINT}`);
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) throw new SsrfError("url_host", `The URL has no host. ${PUBLIC_URL_HINT}`);
  if (BLOCKED_HOSTS.has(host) || host.endsWith(".localhost") || host.endsWith(".local")) {
    throw new SsrfError("host_blocked", "That host is blocked.");
  }
  if (/^\d+$/.test(host) || host.startsWith("0x") || host.includes("%")) {
    throw new SsrfError("host_blocked", "Ambiguous numeric hosts are blocked.");
  }
  if ((isIP(host) !== 0 || host.includes(":")) && classifyIp(host) === "blocked") {
    throw new SsrfError("ip_blocked", "Private, loopback, and link-local addresses are blocked.");
  }
  return url;
}

export function classifyIp(ip: string): "public" | "blocked" {
  const normalized = ip.toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  if (mapped?.[1]) return classifyIpv4(mapped[1]);
  if (normalized.includes(":")) return classifyIpv6(normalized);
  if (isIP(normalized) === 4) return classifyIpv4(normalized);
  return "blocked";
}

function classifyIpv4(ip: string): "public" | "blocked" {
  const parts = ip.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return "blocked";
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return "blocked";
  if (a === 100 && b >= 64 && b <= 127) return "blocked";
  if (a === 169 && b === 254) return "blocked";
  if (a === 172 && b >= 16 && b <= 31) return "blocked";
  if (a === 192 && b === 168) return "blocked";
  if (a === 192 && b === 0) return "blocked";
  if (a === 198 && (b === 18 || b === 19)) return "blocked";
  if (a === 198 && b === 51) return "blocked";
  if (a === 203 && b === 0) return "blocked";
  if (a >= 224) return "blocked";
  return "public";
}

function classifyIpv6(ip: string): "public" | "blocked" {
  const groups = expandGroups(ip);
  if (!groups) return "blocked";
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;

  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) {
    return "blocked";
  }
  if (g0 >= 0xfe80 && g0 <= 0xfeff) return "blocked";
  if (g0 >= 0xfc00 && g0 <= 0xfdff) return "blocked";
  if ((g0 & 0xff00) === 0xff00) return "blocked";
  if (g0 === 0x2001 && g1 === 0x0db8) return "blocked";
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return "blocked";
  // IPv4-compatible ::/96. The URL parser writes these as hex, for example ::7f00:1.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return "blocked";
  // IPv4-mapped ::ffff:0:0/96. The URL parser rewrites [::ffff:127.0.0.1] to ::ffff:7f00:1.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return classifyIpv4(ipv4FromHextets(g6, g7));
  }
  // NAT64 well-known 64:ff9b::/96 and local-use 64:ff9b:1::/48.
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return "blocked";
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) return "blocked";
  // 6to4 embeds an IPv4 address in the next 32 bits.
  if (g0 === 0x2002) return classifyIpv4(ipv4FromHextets(g1, g2));
  // Teredo 2001:0::/32.
  if (g0 === 0x2001 && g1 === 0) return "blocked";
  // ISATAP embeds an IPv4 address after 5efe.
  if (g5 === 0x5efe && (g4 === 0 || g4 === 0x0200)) return classifyIpv4(ipv4FromHextets(g6, g7));
  return "public";
}

function ipv4FromHextets(high: number, low: number): string {
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

function expandGroups(ip: string): [number, number, number, number, number, number, number, number] | null {
  const value = expandIpv6(ip);
  if (!value) return null;
  const groups = value.split(":").map((part) => Number.parseInt(part, 16));
  if (groups.length !== 8 || groups.some((part) => !Number.isInteger(part) || part < 0 || part > 0xffff)) return null;
  return groups as [number, number, number, number, number, number, number, number];
}

function expandIpv6(ip: string): string | null {
  const lower = ip.toLowerCase();
  const halves = lower.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  if (halves.length === 1) {
    if (left.length !== 8) return null;
    return formatGroups(left);
  }
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;
  const groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (groups.length !== 8) return null;
  return formatGroups(groups);
}

function formatGroups(groups: string[]): string | null {
  const out: string[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    out.push(group.padStart(4, "0"));
  }
  return out.join(":");
}
