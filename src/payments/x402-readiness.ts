export const TERMINAL_DECLINES = {
  amount_too_low: 400,
  self_send_not_allowed: 400,
  kyt_risk_detected: 403,
  request_blocked_by_location: 403,
} as const;

export type TerminalDecline = keyof typeof TERMINAL_DECLINES;

export function terminalDecline(reason: string | undefined): TerminalDecline | null {
  if (!reason) return null;
  if (reason in TERMINAL_DECLINES) return reason as TerminalDecline;
  return null;
}

export function utcMonth(date: Date): string {
  return date.toISOString().slice(0, 7);
}

export type ReceiptLookup = (network: string, transaction: string) => Promise<"confirmed" | "failed" | "pending">;

export async function lookupReceipt(rpcUrl: string, transaction: string): Promise<"confirmed" | "failed" | "pending"> {
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_getTransactionReceipt",
      params: [transaction],
    }),
    signal: AbortSignal.timeout(8_000),
  });
  const body = (await response.json()) as { result?: { status?: string } | null };
  if (!body.result) return "pending";
  if (body.result.status === "0x1") return "confirmed";
  if (body.result.status === "0x0") return "failed";
  return "pending";
}
