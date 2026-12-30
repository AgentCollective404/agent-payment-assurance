import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { resolvePublicBaseUrl } from "./public-url.js";

const hex32 = z.string().regex(/^[0-9a-fA-F]{64}$/);

const envSchema = z.object({
  PORT: z.coerce.number().int().min(0).max(65535).default(8787),
  HOST: z.string().min(1).default("0.0.0.0"),
  LOG_LEVEL: z.string().min(1).default("info"),
  DATABASE_URL: z.string().min(1).optional(),
  SQLITE_PATH: z.string().min(1).default("./data/tavern.sqlite"),
  PUBLIC_BASE_URL: z.string().url().optional(),
  LAB_DISABLED: z.string().optional(),
  PAYMENT_PROVIDER: z.enum(["mock", "btcpay", "phoenixd", "nwc"]).default("mock"),
  PRICE_PREFLIGHT_SATS: z.coerce.number().int().min(0).max(1_000_000).default(0),
  PRICE_ADVANCED_SATS: z.coerce.number().int().positive().max(1_000_000).default(10),
  PRICE_DEEP_DIAGNOSTICS_SATS: z.coerce.number().int().positive().max(1_000_000).default(250),
  PRICE_LIVE_TEST_SATS: z.coerce.number().int().positive().max(1_000_000).default(21),
  PRICE_REGRESSION_SATS: z.coerce.number().int().positive().max(1_000_000).default(500),
  PRICE_MONITORING_SATS_PER_MONTH: z.coerce.number().int().positive().max(10_000_000).default(5000),
  PAYMENTS_DISABLED: z.string().optional(),
  INTERNAL_CLIENTS: z.string().optional(),
  VERIFY_CACHE_TTL_SEC: z.coerce.number().int().positive().max(86_400).default(3600),
  REPORT_SIGNING_PRIVATE_KEY_HEX: hex32.optional(),
  MACAROON_ROOT_KEY_HEX: hex32.optional(),
  DEV_KEYS_PATH: z.string().min(1).default("./data/dev-keys.json"),
  SCAN_TIMEOUT_MS: z.coerce.number().int().positive().max(30_000).default(5_000),
  SCAN_MAX_BYTES: z.coerce.number().int().positive().max(1_000_000).default(65_536),
  SCAN_RATE_LIMIT_MAX: z.coerce.number().int().positive().max(10_000).default(30),
  SCAN_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RUN_RATE_LIMIT_MAX: z.coerce.number().int().positive().max(10_000).default(60),
  MCP_ALLOWED_ORIGINS: z.string().optional(),
  BTCPAY_URL: z.string().optional(),
  BTCPAY_API_KEY: z.string().optional(),
  BTCPAY_STORE_ID: z.string().optional(),
  PHOENIXD_URL: z.string().optional(),
  PHOENIXD_PASSWORD: z.string().optional(),
  REAL_PAYMENTS_ENABLED: z.string().optional(),
  NWC_CONNECTION_URI: z.string().min(1).optional(),
  FUNNEL_CALL_COST_USD: z.coerce.number().min(0).max(1000).default(0),
  FUNNEL_FACILITATOR_FEE_BPS: z.coerce.number().int().min(0).max(10_000).default(0),
  X402_ENABLED: z.string().optional(),
  X402_NETWORK: z.enum(["base-sepolia", "base"]).default("base-sepolia"),
  X402_PAY_TO: z.string().optional(),
  X402_APPROVED_PAY_TO: z.string().optional(),
  X402_FACILITATOR_URL: z.string().url().optional(),
  X402_MAINNET_APPROVED: z.string().optional(),
  X402_VERIFY_PRICE_USD: z.coerce.number().positive().max(100).default(0.005),
  X402_DIAGNOSTICS_PRICE_USD: z.coerce.number().positive().max(100).default(0.01),
  X402_KILL_SWITCH: z.string().optional(),
  X402_DAILY_PAID_LIMIT: z.coerce.number().int().positive().max(100_000).default(100),
  X402_DAILY_PAYER_LIMIT: z.coerce.number().int().positive().max(100_000).default(20),
  X402_MONTHLY_SETTLEMENT_LIMIT: z.coerce.number().int().positive().max(1_000_000).default(1000),
  X402_PRICE_CEILING_USD: z.coerce.number().positive().max(100).default(0.05),
  X402_SETTLEMENT_FAILURE_LIMIT: z.coerce.number().int().positive().max(1000).default(3),
  X402_OPERATOR_TOKEN: z.string().min(1).optional(),
  X402_DAILY_OUTBOUND_LIMIT: z.coerce.number().int().positive().max(1_000_000).default(1000),
  X402_TEST_DEPLOYMENT: z.string().optional(),
  X402_FACILITATOR: z.enum(["public", "cdp"]).default("public"),
});

export type AppConfig = {
  port: number;
  host: string;
  logLevel: string;
  databaseUrl: string | null;
  sqlitePath: string;
  publicBaseUrl: string | null;
  labDisabled: boolean;
  paymentProvider: "mock" | "btcpay" | "phoenixd" | "nwc";
  realPaymentsEnabled: boolean;
  /** Present only in process memory. Never log or return this value. */
  nwcConnectionUri: string | null;
  paymentsDisabled: boolean;
  internalClients: string[];
  verifyCacheTtlSec: number;
  prices: {
    preflightSats: number;
    advancedSats: number;
    deepDiagnosticsSats: number;
    liveTestSats: number;
    regressionSats: number;
    monitoringSatsPerMonth: number;
  };
  signingPrivateKey: Uint8Array;
  macaroonRootKey: Uint8Array;
  keySource: "env" | "file" | "generated" | "ephemeral" | "injected";
  scanTimeoutMs: number;
  scanMaxBytes: number;
  scanRateLimitMax: number;
  scanRateLimitWindowMs: number;
  runRateLimitMax: number;
  rateLimitEnabled: boolean;
  mcpAllowedOrigins: string[];
  funnelCallCostUsd: number;
  funnelFacilitatorFeeBps: number;
  x402: {
    enabled: boolean;
    network: "base-sepolia" | "base";
    payTo: string | null;
    approvedPayTo: string | null;
    facilitatorUrl: string;
    mainnetApproved: boolean;
    verifyPriceUsd: number;
    diagnosticsPriceUsd: number;
    killSwitch: boolean;
    dailyPaidLimit: number;
    dailyPayerLimit: number;
    monthlySettlementLimit: number;
    priceCeilingUsd: number;
    settlementFailureLimit: number;
    operatorToken: string | null;
    dailyOutboundLimit: number;
    testDeployment: boolean;
    facilitator: "public" | "cdp";
  };
  reservedAdapters: {
    btcpay: { url?: string; apiKey?: string; storeId?: string };
    phoenixd: { url?: string; password?: string };
  };
};

export function realPaymentsActive(config: Pick<AppConfig, "paymentProvider" | "realPaymentsEnabled">): boolean {
  return config.paymentProvider === "nwc" && config.realPaymentsEnabled;
}

const WALLET_SECRET_ENV = [
  "WALLET_SEED",
  "WALLET_MNEMONIC",
  "MNEMONIC",
  "LND_SEED",
  "NODE_SEED",
  "BITCOIN_SEED",
  "XPRV",
  "XPUB",
  "WALLET_PRIVATE_KEY",
  "LIGHTNING_PRIVATE_KEY",
];

export function assertNoWalletSecrets(env: NodeJS.ProcessEnv): void {
  for (const key of WALLET_SECRET_ENV) {
    const value = env[key];
    if (typeof value === "string" && value.length > 0) {
      throw new Error(
        `Refusing to start: ${key} is set. This service does not accept wallet seeds or private keys.`,
      );
    }
  }
}

function truthy(value: string | undefined): boolean {
  if (!value) return false;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

type KeyFile = { signingPrivateKeyHex: string; macaroonRootKeyHex: string };

function loadOrCreateKeys(
  env: z.infer<typeof envSchema>,
  persist: boolean,
): { signing: Uint8Array; macaroon: Uint8Array; source: AppConfig["keySource"] } {
  if (env.REPORT_SIGNING_PRIVATE_KEY_HEX && env.MACAROON_ROOT_KEY_HEX) {
    return {
      signing: Buffer.from(env.REPORT_SIGNING_PRIVATE_KEY_HEX, "hex"),
      macaroon: Buffer.from(env.MACAROON_ROOT_KEY_HEX, "hex"),
      source: "env",
    };
  }
  if (env.REPORT_SIGNING_PRIVATE_KEY_HEX || env.MACAROON_ROOT_KEY_HEX) {
    throw new Error(
      "Set both REPORT_SIGNING_PRIVATE_KEY_HEX and MACAROON_ROOT_KEY_HEX, or neither. These are report-signing and macaroon keys, not wallet keys.",
    );
  }
  if (persist) {
    try {
      const raw = readFileSync(env.DEV_KEYS_PATH, "utf8");
      const parsed = JSON.parse(raw) as KeyFile;
      if (hex32.safeParse(parsed.signingPrivateKeyHex).success && hex32.safeParse(parsed.macaroonRootKeyHex).success) {
        return {
          signing: Buffer.from(parsed.signingPrivateKeyHex, "hex"),
          macaroon: Buffer.from(parsed.macaroonRootKeyHex, "hex"),
          source: "file",
        };
      }
    } catch {
      // Generate below.
    }
    const signing = randomBytes(32);
    const macaroon = randomBytes(32);
    try {
      mkdirSync(dirname(env.DEV_KEYS_PATH), { recursive: true });
      const body: KeyFile = {
        signingPrivateKeyHex: signing.toString("hex"),
        macaroonRootKeyHex: macaroon.toString("hex"),
      };
      writeFileSync(env.DEV_KEYS_PATH, JSON.stringify(body, null, 2), { mode: 0o600 });
      return { signing, macaroon, source: "generated" };
    } catch {
      return { signing, macaroon, source: "ephemeral" };
    }
  }
  return { signing: randomBytes(32), macaroon: randomBytes(32), source: "ephemeral" };
}

export function loadConfig(env: NodeJS.ProcessEnv, options?: { persistKeys?: boolean }): AppConfig {
  const parsed = envSchema.parse(env);
  const keys = loadOrCreateKeys(parsed, options?.persistKeys ?? true);
  return configFrom(parsed, keys.signing, keys.macaroon, keys.source, true);
}

export function createTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const parsed = envSchema.parse({});
  const signing = Buffer.from("11".repeat(32), "hex");
  const macaroon = Buffer.from("22".repeat(32), "hex");
  const base = configFrom(parsed, signing, macaroon, "injected", false);
  return {
    ...base,
    sqlitePath: ":memory:",
    logLevel: "silent",
    rateLimitEnabled: false,
    labDisabled: false,
    paymentProvider: "mock",
    ...overrides,
    prices: { ...base.prices, ...overrides.prices },
    x402: { ...base.x402, ...overrides.x402 },
    reservedAdapters: overrides.reservedAdapters ?? base.reservedAdapters,
  };
}

function configFrom(
  env: z.infer<typeof envSchema>,
  signing: Uint8Array,
  macaroon: Uint8Array,
  keySource: AppConfig["keySource"],
  rateLimitEnabled: boolean,
): AppConfig {
  return {
    port: env.PORT,
    host: env.HOST,
    logLevel: env.LOG_LEVEL,
    databaseUrl: env.DATABASE_URL ?? null,
    sqlitePath: env.SQLITE_PATH,
    publicBaseUrl: resolvePublicBaseUrl(env.PUBLIC_BASE_URL, process.env.NODE_ENV),
    labDisabled: truthy(env.LAB_DISABLED),
    paymentProvider: env.PAYMENT_PROVIDER,
    realPaymentsEnabled: truthy(env.REAL_PAYMENTS_ENABLED),
    nwcConnectionUri: env.NWC_CONNECTION_URI ?? null,
    paymentsDisabled: truthy(env.PAYMENTS_DISABLED),
    internalClients: (env.INTERNAL_CLIENTS ?? "smoke,demo,ci,sample-agent")
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
    verifyCacheTtlSec: env.VERIFY_CACHE_TTL_SEC,
    prices: {
      preflightSats: env.PRICE_PREFLIGHT_SATS,
      advancedSats: env.PRICE_ADVANCED_SATS,
      deepDiagnosticsSats: env.PRICE_DEEP_DIAGNOSTICS_SATS,
      liveTestSats: env.PRICE_LIVE_TEST_SATS,
      regressionSats: env.PRICE_REGRESSION_SATS,
      monitoringSatsPerMonth: env.PRICE_MONITORING_SATS_PER_MONTH,
    },
    signingPrivateKey: signing,
    macaroonRootKey: macaroon,
    keySource,
    scanTimeoutMs: env.SCAN_TIMEOUT_MS,
    scanMaxBytes: env.SCAN_MAX_BYTES,
    scanRateLimitMax: env.SCAN_RATE_LIMIT_MAX,
    scanRateLimitWindowMs: env.SCAN_RATE_LIMIT_WINDOW_MS,
    runRateLimitMax: env.RUN_RATE_LIMIT_MAX,
    rateLimitEnabled,
    funnelCallCostUsd: env.FUNNEL_CALL_COST_USD,
    funnelFacilitatorFeeBps: env.FUNNEL_FACILITATOR_FEE_BPS,
    x402: {
      enabled: truthy(env.X402_ENABLED),
      network: env.X402_NETWORK,
      payTo: env.X402_PAY_TO ?? null,
      approvedPayTo: env.X402_APPROVED_PAY_TO ?? null,
      facilitatorUrl:
        env.X402_FACILITATOR_URL ??
        (env.X402_FACILITATOR === "cdp" || env.X402_NETWORK === "base"
          ? "https://api.cdp.coinbase.com/platform/v2/x402"
          : "https://x402.org/facilitator"),
      mainnetApproved: truthy(env.X402_MAINNET_APPROVED),
      verifyPriceUsd: env.X402_VERIFY_PRICE_USD,
      diagnosticsPriceUsd: env.X402_DIAGNOSTICS_PRICE_USD,
      killSwitch: truthy(env.X402_KILL_SWITCH),
      dailyPaidLimit: env.X402_DAILY_PAID_LIMIT,
      dailyPayerLimit: env.X402_DAILY_PAYER_LIMIT,
      monthlySettlementLimit: env.X402_MONTHLY_SETTLEMENT_LIMIT,
      priceCeilingUsd: env.X402_PRICE_CEILING_USD,
      settlementFailureLimit: env.X402_SETTLEMENT_FAILURE_LIMIT,
      operatorToken: env.X402_OPERATOR_TOKEN ?? null,
      dailyOutboundLimit: env.X402_DAILY_OUTBOUND_LIMIT,
      testDeployment: truthy(env.X402_TEST_DEPLOYMENT),
      facilitator: env.X402_FACILITATOR,
    },
    mcpAllowedOrigins: (env.MCP_ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
    reservedAdapters: {
      btcpay: {
        ...(env.BTCPAY_URL ? { url: env.BTCPAY_URL } : {}),
        ...(env.BTCPAY_API_KEY ? { apiKey: env.BTCPAY_API_KEY } : {}),
        ...(env.BTCPAY_STORE_ID ? { storeId: env.BTCPAY_STORE_ID } : {}),
      },
      phoenixd: {
        ...(env.PHOENIXD_URL ? { url: env.PHOENIXD_URL } : {}),
        ...(env.PHOENIXD_PASSWORD ? { password: env.PHOENIXD_PASSWORD } : {}),
      },
    },
  };
}

export function satsToMsat(sats: number): number {
  if (!Number.isInteger(sats) || sats <= 0) {
    throw new Error("Price in sats must be a positive integer.");
  }
  return sats * 1000;
}
