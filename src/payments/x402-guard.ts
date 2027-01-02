import { USDC, type X402Network } from "./x402-base.js";

export type PaymentCheck =
  | { ok: true; nonce: string; payer: string | null }
  | { ok: false; reason: string };

const seen = new Map<string, number>();
const inflight = new Set<string>();

export function inspectPaymentPayload(
  payload: unknown,
  expected: { network: X402Network; amount: string; payTo: string; nowSec: number },
): PaymentCheck {
  if (!payload || typeof payload !== "object") return { ok: false, reason: "payment payload missing" };
  const body = payload as Record<string, unknown>;
  if (body.x402Version !== 2) return { ok: false, reason: "x402Version must be 2" };
  const accepted = body.accepted && typeof body.accepted === "object" ? (body.accepted as Record<string, unknown>) : null;
  const inner = body.payload && typeof body.payload === "object" ? (body.payload as Record<string, unknown>) : null;
  const authorization =
    inner?.authorization && typeof inner.authorization === "object" ? (inner.authorization as Record<string, unknown>) : null;
  if (!accepted || !authorization) return { ok: false, reason: "payment authorization missing" };
  const token = USDC[expected.network];
  if (accepted.network !== token.network) return { ok: false, reason: "wrong network" };
  if (String(accepted.asset).toLowerCase() !== token.asset.toLowerCase()) return { ok: false, reason: "wrong asset" };
  if (String(accepted.amount) !== expected.amount) return { ok: false, reason: "wrong amount" };
  if (String(accepted.payTo).toLowerCase() !== expected.payTo.toLowerCase()) return { ok: false, reason: "wrong recipient" };
  if (String(authorization.to).toLowerCase() !== expected.payTo.toLowerCase()) return { ok: false, reason: "wrong recipient" };
  if (String(authorization.value) !== expected.amount) return { ok: false, reason: "wrong amount" };
  const validBefore = Number(authorization.validBefore);
  const validAfter = Number(authorization.validAfter ?? 0);
  if (!Number.isFinite(validBefore) || validBefore <= expected.nowSec) return { ok: false, reason: "authorization expired" };
  if (Number.isFinite(validAfter) && validAfter > expected.nowSec) return { ok: false, reason: "authorization not yet valid" };
  const nonce = typeof authorization.nonce === "string" ? authorization.nonce : "";
  if (!nonce) return { ok: false, reason: "authorization nonce missing" };
  const payer = typeof authorization.from === "string" ? authorization.from : null;
  return { ok: true, nonce, payer };
}

export function claimNonce(nonce: string, nowMs: number): "ok" | "replay" | "concurrent" {
  for (const [key, expires] of seen) {
    if (expires <= nowMs) seen.delete(key);
  }
  if (seen.has(nonce)) return "replay";
  if (inflight.has(nonce)) return "concurrent";
  inflight.add(nonce);
  return "ok";
}

export function finishNonce(nonce: string, settled: boolean, nowMs: number): void {
  inflight.delete(nonce);
  if (settled) seen.set(nonce, nowMs + 10 * 60_000);
}

export function resetPaymentGuard(): void {
  seen.clear();
  inflight.clear();
}
