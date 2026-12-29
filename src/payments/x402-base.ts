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

export function assertX402Startup(input: {
  enabled: boolean;
  network: X402Network;
  payTo: string | null;
  realPaymentsEnabled: boolean;
  mainnetApproved: boolean;
}): void {
  if (!input.enabled) return;
  if (!input.payTo || !/^0x[0-9a-fA-F]{40}$/.test(input.payTo)) {
    throw new Error("X402_ENABLED requires X402_PAY_TO to be a 20-byte address.");
  }
  if (input.network === "base" && !(input.realPaymentsEnabled && input.mainnetApproved)) {
    throw new Error(
      "Base mainnet x402 requires REAL_PAYMENTS_ENABLED=true and X402_MAINNET_APPROVED=true. Refusing to start.",
    );
  }
}

export function bazaarExtension(description: string): Record<string, unknown> {
  return {
    bazaar: {
      info: {
        input: {
          type: "http",
          method: "POST",
          bodyType: "json",
          body: { url: "https://merchant.example/paid" },
        },
        output: {
          type: "json",
          example: { report_type: "agent-tavern.verification.v1", charged: true },
        },
      },
      schema: {
        properties: {
          input: {
            type: "object",
            required: ["url"],
            properties: { url: { type: "string" } },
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
}): string {
  const token = USDC[input.settings.network];
  const body = {
    x402Version: 2,
    error: "PAYMENT-SIGNATURE header is required",
    resource: {
      url: input.resourceUrl,
      description: input.description,
      mimeType: "application/json",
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

export type Facilitator = {
  verify(payload: unknown, requirements: unknown): Promise<{ isValid: boolean; payer?: string; invalidReason?: string }>;
  settle(payload: unknown, requirements: unknown): Promise<{ success: boolean; transaction?: string; payer?: string; errorReason?: string }>;
};

export function httpFacilitator(baseUrl: string): Facilitator {
  const root = baseUrl.replace(/\/$/, "");
  return {
    async verify(paymentPayload, paymentRequirements) {
      const response = await fetch(`${root}/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ x402Version: 2, paymentPayload, paymentRequirements }),
      });
      const body = (await response.json()) as { isValid?: boolean; payer?: string; invalidReason?: string };
      return { isValid: body.isValid === true, payer: body.payer, invalidReason: body.invalidReason };
    },
    async settle(paymentPayload, paymentRequirements) {
      const response = await fetch(`${root}/settle`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ x402Version: 2, paymentPayload, paymentRequirements }),
      });
      const body = (await response.json()) as {
        success?: boolean;
        transaction?: string;
        payer?: string;
        errorReason?: string;
      };
      return {
        success: body.success === true,
        transaction: body.transaction,
        payer: body.payer,
        errorReason: body.errorReason,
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
