export type X402Network = "base-sepolia" | "base";

export type X402Settings = {
  enabled: boolean;
  network: X402Network;
  payTo: string | null;
  facilitatorUrl: string;
  verifyPriceUsd: number;
  diagnosticsPriceUsd: number;
};

export const USDC = {
  "base-sepolia": {
    network: "eip155:84532",
    asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    name: "USDC",
    version: "2",
  },
  base: {
    network: "eip155:8453",
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    name: "USDC",
    version: "2",
  },
} as const;

export function usdToAtomic(usd: number): string {
  return String(Math.round(usd * 1_000_000));
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function assertX402Startup(input: {
  enabled: boolean;
  network: X402Network;
  payTo: string | null;
  approvedPayTo?: string | null;
  realPaymentsEnabled: boolean;
  mainnetApproved: boolean;
  verifyPriceUsd?: number;
  priceCeilingUsd?: number;
  facilitatorUrl?: string | null;
  walletSecret?: string | null;
  testDeployment?: boolean;
  publicBaseUrl?: string | null;
}): void {
  if (!input.enabled) return;
  if (input.walletSecret) {
    throw new Error("Paid mode does not use CDP_WALLET_SECRET and will not create a wallet. Refusing to start.");
  }
  if (input.testDeployment && input.network !== "base-sepolia") {
    throw new Error("The Bazaar test deployment is locked to Base Sepolia and refuses mainnet.");
  }
  if (input.testDeployment && input.publicBaseUrl?.includes("agent-payment-assurance.apps.grok.bot")) {
    throw new Error("The Bazaar test deployment cannot use the production hostname.");
  }
  if (!input.payTo || !ADDRESS.test(input.payTo)) {
    throw new Error("X402_ENABLED requires X402_PAY_TO to be a 20-byte address.");
  }
  if (!input.approvedPayTo || !ADDRESS.test(input.approvedPayTo)) {
    throw new Error("X402_ENABLED requires X402_APPROVED_PAY_TO to be the approved receiving address.");
  }
  if (input.payTo.toLowerCase() !== input.approvedPayTo.toLowerCase()) {
    throw new Error("X402_PAY_TO differs from X402_APPROVED_PAY_TO. Refusing to start.");
  }
  const ceiling = input.priceCeilingUsd ?? 0.05;
  if (input.verifyPriceUsd !== undefined && input.verifyPriceUsd > ceiling) {
    throw new Error("X402_VERIFY_PRICE_USD exceeds the configured price ceiling. Refusing to start.");
  }
  if (input.verifyPriceUsd !== undefined && input.verifyPriceUsd !== 0.005) {
    throw new Error("Paid mode allows only POST /v1/verify at X402_VERIFY_PRICE_USD=0.005. Refusing to start.");
  }
  if (input.network === "base" && !(input.realPaymentsEnabled && input.mainnetApproved)) {
    throw new Error(
      "Base mainnet x402 requires REAL_PAYMENTS_ENABLED=true and X402_MAINNET_APPROVED=true. Refusing to start.",
    );
  }
  if (input.network === "base" && !input.facilitatorUrl) {
    throw new Error("Live Base x402 requires X402_FACILITATOR_URL. Refusing to start.");
  }
}

export const VERIFY_DISCOVERY_DESCRIPTION =
  "Agent Assurance inspects one public URL without paying it and returns a signed report. The report states whether the response is a well-formed x402 or L402 payment request, the HTTPS and certificate result, detected problems, and the limits of the evidence. The report describes one response and is not a rating of the seller.";

export const VERIFY_RESOURCE_TAGS = ["x402", "x402 preflight", "x402 endpoint check", "L402", "signed report"] as const;

export const VERIFY_DISCOVERY_INPUT = {
  type: "http",
  method: "POST",
  bodyType: "json",
  body: { url: "https://merchant.example/paid" },
} as const;

export function bazaarExtension(description: string): Record<string, unknown> {
  return {
    bazaar: {
      info: {
        input: VERIFY_DISCOVERY_INPUT,
        output: {
          type: "json",
          example: {
            cached: false,
            charged: true,
            report: {
              report_type: "agent-tavern.verification.v1",
              url: "https://merchant.example/paid",
              http_status: 402,
              well_formed: true,
              issues: [],
              disclaimer: "Advanced verification of observable request properties. It is not a certification and it does not decide whether to pay.",
            },
          },
        },
      },
      schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        required: ["input"],
        properties: {
          input: {
            type: "object",
            required: ["type", "method", "bodyType", "body"],
            properties: {
              type: { const: "http" },
              method: { const: "POST" },
              bodyType: { const: "json" },
              body: {
                type: "object",
                required: ["url"],
                properties: {
                  url: { type: "string", description: "Public HTTP URL of the response to inspect." },
                },
              },
            },
          },
          output: {
            type: "object",
            required: ["cached", "charged", "report"],
            properties: {
              cached: { type: "boolean" },
              charged: { type: "boolean" },
              report: {
                type: "object",
                required: [
                  "report_type",
                  "url",
                  "final_url",
                  "observed_at",
                  "http_status",
                  "tls",
                  "well_formed",
                  "protocols",
                  "issues",
                  "risks",
                  "invoices",
                  "evidence_limitations",
                  "disclaimer",
                  "kid",
                  "signature",
                ],
                properties: {
                  report_type: { const: "agent-tavern.verification.v1" },
                  simulated_payment: { type: "boolean" },
                  real_funds: { type: "boolean" },
                  price_msat: { type: "integer" },
                  payment_hash: { type: "string" },
                  url: { type: "string" },
                  final_url: { type: "string" },
                  observed_at: { type: "string" },
                  http_status: { type: "integer" },
                  tls: { type: "object" },
                  well_formed: { type: "boolean" },
                  protocols: { type: "array", items: { type: "string" } },
                  issues: { type: "array" },
                  risks: { type: "array" },
                  invoices: { type: "array" },
                  historical_observations: { type: "integer" },
                  historical_note: { type: "string" },
                  remediation: { type: "array" },
                  evidence_limitations: { type: "array", items: { type: "string" } },
                  operator_decides: { type: "boolean" },
                  disclaimer: { type: "string" },
                  kid: { type: "string" },
                  signature: { type: "object" },
                },
              },
            },
          },
        },
      },
      description,
    },
  };
}

export function paymentRequiredHeader(input: {
  settings: X402Settings;
  resourceUrl: string;
  priceUsd: number;
  description: string;
  iconUrl?: string;
}): string {
  const token = USDC[input.settings.network];
  const body = {
    x402Version: 2,
    error: "PAYMENT-SIGNATURE header is required",
    resource: {
      url: input.resourceUrl,
      description: input.description,
      mimeType: "application/json",
      serviceName: "Agent Assurance",
      tags: [...VERIFY_RESOURCE_TAGS],
      ...(input.iconUrl ? { iconUrl: input.iconUrl } : {}),
    },
    accepts: [
      {
        scheme: "exact",
        network: token.network,
        amount: usdToAtomic(input.priceUsd),
        asset: token.asset,
        payTo: input.settings.payTo,
        maxTimeoutSeconds: 60,
        extra: { name: token.name, version: token.version },
      },
    ],
    extensions: bazaarExtension(input.description),
  };
  return Buffer.from(JSON.stringify(body), "utf8").toString("base64");
}

export type FacilitatorResult = {
  isValid?: boolean;
  success?: boolean;
  transaction?: string;
  payer?: string;
  invalidReason?: string;
  errorReason?: string;
  network?: string;
  bazaarStatus?: string;
  bazaarRejectedReason?: string;
};

export type Facilitator = {
  verify(payload: unknown, requirements: unknown): Promise<{ isValid: boolean; payer?: string; invalidReason?: string; bazaarStatus?: string }>;
  settle(
    payload: unknown,
    requirements: unknown,
  ): Promise<{
    success: boolean;
    transaction?: string;
    payer?: string;
    errorReason?: string;
    network?: string;
    bazaarStatus?: string;
    bazaarRejectedReason?: string;
  }>;
};

export function readBazaarExtensionResponse(header: string | null): { status?: string; rejectedReason?: string } {
  if (!header) return {};
  try {
    const decoded = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as {
      bazaar?: { status?: string; rejectedReason?: string };
    };
    return {
      status: decoded.bazaar?.status,
      rejectedReason: decoded.bazaar?.rejectedReason,
    };
  } catch {
    return {};
  }
}

export function httpFacilitator(
  baseUrl: string,
  auth?: { authorization: (method: string, path: string) => Promise<string> },
): Facilitator {
  const root = baseUrl.replace(/\/$/, "");
  async function post(path: "/verify" | "/settle", paymentPayload: unknown, paymentRequirements: unknown): Promise<FacilitatorResult> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (auth) headers.authorization = `Bearer ${await auth.authorization("POST", `${new URL(root).pathname}${path}`)}`;
    const response = await fetch(`${root}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ x402Version: 2, paymentPayload, paymentRequirements }),
      signal: AbortSignal.timeout(path === "/settle" ? 15_000 : 10_000),
    });
    const bazaar = readBazaarExtensionResponse(response.headers.get("extension-responses"));
    const body = (await response.json()) as FacilitatorResult;
    return { ...body, bazaarStatus: bazaar.status, bazaarRejectedReason: bazaar.rejectedReason };
  }
  return {
    async verify(paymentPayload, paymentRequirements) {
      const body = await post("/verify", paymentPayload, paymentRequirements);
      return { isValid: body.isValid === true, payer: body.payer, invalidReason: body.invalidReason, bazaarStatus: body.bazaarStatus };
    },
    async settle(paymentPayload, paymentRequirements) {
      const body = await post("/settle", paymentPayload, paymentRequirements);
      return {
        success: body.success === true,
        transaction: body.transaction,
        payer: body.payer,
        errorReason: body.errorReason,
        network: body.network,
        bazaarStatus: body.bazaarStatus,
        bazaarRejectedReason: body.bazaarRejectedReason,
      };
    },
  };
}

export function decodePaymentSignature(header: string | undefined): unknown | null {
  if (!header) return null;
  try {
    return JSON.parse(Buffer.from(header, "base64").toString("utf8")) as unknown;
  } catch {
    return null;
  }
}
