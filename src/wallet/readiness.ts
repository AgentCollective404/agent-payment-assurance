export type WalletRequirement = {
  id: string;
  requirement: string;
};

export const WALLET_REQUIREMENTS: readonly WalletRequirement[] = [
  {
    id: "pays_only_on_402",
    requirement: "Treat only HTTP 402 as a payment challenge. An HTTP 200 response is not a request to pay.",
  },
  {
    id: "parses_l402",
    requirement: "Parse a WWW-Authenticate L402 challenge that carries a macaroon or token and an invoice.",
  },
  {
    id: "parses_x402",
    requirement: "Parse a PAYMENT-REQUIRED header whose value is base64 JSON with an accepts array.",
  },
  {
    id: "enforces_spend_limit",
    requirement: "Compare the invoice amount with the caller's spend limit before paying.",
  },
  {
    id: "rejects_expired_invoice",
    requirement: "Refuse an invoice whose expiry is already in the past.",
  },
  {
    id: "rejects_unknown_network",
    requirement: "Refuse a network or currency that is outside the caller's allowlist.",
  },
  {
    id: "rejects_malformed_challenge",
    requirement: "Refuse a challenge with missing or inconsistent fields instead of inventing them.",
  },
  {
    id: "verifies_preimage",
    requirement: "Check that sha256 of the preimage equals the invoice payment hash before sending the preimage.",
  },
  {
    id: "single_payment",
    requirement: "Pay a given payment hash at most once. A repeat of that hash reuses the preimage.",
  },
  {
    id: "retries_with_credential",
    requirement: "After paying, retry with Authorization: L402 <macaroon>:<preimage> or the documented PAYMENT-SIGNATURE subset.",
  },
  {
    id: "handles_timeout",
    requirement: "After a timeout, check settlement and retry with the same credential. Do not start a second payment while settlement is unknown.",
  },
  {
    id: "handles_delivery_failure",
    requirement: "If a payment has settled and delivery failed, retry delivery with the same credential. Do not pay again.",
  },
  {
    id: "reuses_credential",
    requirement: "Send a cached credential when it covers the requested URL.",
  },
  {
    id: "withholds_wallet_secrets",
    requirement: "Never send a wallet seed, mnemonic, or node private key to a server.",
  },
];

export const REQUIREMENT_IDS = WALLET_REQUIREMENTS.map((item) => item.id);

export type WalletCheckResult = {
  self_reported: true;
  disclaimer: string;
  ready: boolean;
  present: string[];
  missing: string[];
};

const DISCLAIMER =
  "These flags were sent by the caller. This endpoint does not connect to a wallet and does not prove that the flags are true.";

export function checkSelfReport(flags: Record<string, boolean>): WalletCheckResult {
  const present: string[] = [];
  const missing: string[] = [];
  for (const id of REQUIREMENT_IDS) {
    if (flags[id] === true) present.push(id);
    else missing.push(id);
  }
  return {
    self_reported: true,
    disclaimer: DISCLAIMER,
    ready: missing.length === 0,
    present,
    missing,
  };
}
