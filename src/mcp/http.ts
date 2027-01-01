import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { quickScan } from "../checks.js";
import { catalogDrift } from "../drift.js";
import { APP_VERSION } from "../version.js";
import type { AppConfig } from "../config.js";
import { createLabRun, finishLabRun, type LabServices } from "../lab/engine.js";
import type { ChallengeFetcher } from "../scan/fetch.js";
import { SsrfError } from "../http/errors.js";
import { PUBLIC_URL_EXAMPLE, PUBLIC_URL_HINT } from "../scan/failure.js";

type Session = { transport: StreamableHTTPServerTransport; server: McpServer };

export type McpRuntime = {
  config: AppConfig;
  services: LabServices;
  fetcher: ChallengeFetcher;
  baseUrl: () => string;
};

export function createMcpHandler(
  runtime: McpRuntime,
  options?: { maxSessions?: number },
): {
  handle: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  close: () => Promise<void>;
} {
  const maxSessions = options?.maxSessions ?? 200;
  const sessions = new Map<string, Session>();

  function buildServer(): McpServer {
    const server = new McpServer(
      { name: "agent-payment-assurance", version: APP_VERSION },
      {
        instructions:
          "Agent Assurance checks whether an API or tool result can be trusted before your agent acts on it. It does free, zero-funds preflight validation, catalog price-drift detection, and simulated payment-failure testing for HTTP 402, x402 (USDC/EVM/Solana), and L402 (Lightning/Bitcoin) endpoints. Call scan_endpoint before paying any unknown HTTP 402, x402, or L402 API. Call check_catalog_drift to verify whether a live 402 price matches a declared /.well-known/x402 manifest, a third-party directory, or an expected price. Call start_simulator_run, exercise the returned scenario URLs, then call get_readiness_report with finish true to test payment-failure handling without real funds. No real bitcoin or USDC moves. Reports are not certifications.",
      },
    );
    server.registerTool(
      "scan_endpoint",
      {
        title: "Scan endpoint",
        description:
          `Use before paying an HTTP 402, x402 (USDC), or L402 (Lightning/Bitcoin) API endpoint. Example input: { "url": "${PUBLIC_URL_EXAMPLE}" }. Fetches the URL once without paying, validates TLS and payment challenge formatting, and returns detected protocols (x402, l402), http_status, tls validity, well_formed boolean, and structured issues and risks. If the site cannot be reached, the result is check_status could_not_check with a failure_reason of dns_failed, timeout, tls_error, or unreachable. Does not pay and does not certify operator trustworthiness.`,
        inputSchema: {
          url: z
            .string()
            .min(8)
            .max(2048)
            .describe(`Full https URL of an x402 or L402 HTTP 402 endpoint, for example ${PUBLIC_URL_EXAMPLE}.`),
          method: z.enum(["GET", "HEAD", "POST"]).optional().describe("HTTP method to test. Default GET. POST is sent only when the caller asks for it."),
          json: z.unknown().optional().describe("Optional JSON body for POST, at most 4096 bytes. Credentials are rejected."),
        },
        annotations: { readOnlyHint: true },
      },
      async ({ url, method, json }) => {
        try {
          const report = await quickScan(runtime.fetcher, url, runtime.services.now(), { method, json });
          return { content: [{ type: "text", text: JSON.stringify(report) }] };
        } catch (error) {
          const message = error instanceof SsrfError ? error.message : `The scan could not be completed. ${PUBLIC_URL_HINT}`;
          return { isError: true, content: [{ type: "text", text: message }] };
        }
      },
    );
    server.registerTool(
      "start_simulator_run",
      {
        title: "Start simulator run",
        description:
          "Use to test how an AI agent or payment client handles payment failures before using real funds. Creates a zero-funds mock lab run and returns scenario URLs that simulate failure modes (malformed 402 challenges, overcharges, wrong network, replay/duplicate requests, and expired invoices). Exercise the returned URLs with your client under your spend limit, then call get_readiness_report with the returned run_id and finish: true to grade the run. No real bitcoin or USDC moves.",
        inputSchema: {
          spend_limit_msat: z
            .number()
            .int()
            .positive()
            .max(100_000_000_000)
            .describe("Maximum simulated spend for this lab run, in millisatoshis (1 to 100,000,000,000)."),
          accepted_networks: z
            .array(z.string().min(1).max(64).describe("A payment network name the caller accepts."))
            .min(1)
            .max(8)
            .describe('Payment networks the caller accepts, e.g. "bitcoin" or "lightning" (1 to 8 names).'),
          label: z.string().max(80).optional().describe("Optional short label to identify this lab run (up to 80 characters)."),
        },
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      async ({ spend_limit_msat, accepted_networks, label }) => {
        const run = await createLabRun(
          runtime.services,
          { spendLimitMsat: spend_limit_msat, acceptedNetworks: accepted_networks, label: label ?? null },
          runtime.baseUrl(),
        );
        return { content: [{ type: "text", text: JSON.stringify(run) }] };
      },
    );
    server.registerTool(
      "get_readiness_report",
      {
        title: "Readiness report",
        description:
          "Use after calling start_simulator_run and exercising its scenario URLs. Returns the signed readiness report for run_id with observed scenario outcomes, pass/fail grades, and failure diagnostics. Set finish: true to finalize and grade the run before returning. Covers simulated funds only; not a certification.",
        inputSchema: {
          run_id: z.string().min(4).max(80).describe("ID of the simulator lab run returned by start_simulator_run."),
          finish: z
            .boolean()
            .optional()
            .describe("Set true to grade and finalize the run before returning the report; default false."),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      },
      async ({ run_id, finish }) => {
        if (finish === true) {
          const report = await finishLabRun(runtime.services, run_id);
          return { content: [{ type: "text", text: JSON.stringify(report) }] };
        }
        const existing = await runtime.services.store.getReport(run_id);
        if (!existing) {
          return {
            isError: true,
            content: [{ type: "text", text: "No report is stored for that run. Finish the run first." }],
          };
        }
        return { content: [{ type: "text", text: existing }] };
      },
    );
    server.registerTool(
      "check_catalog_drift",
      {
        title: "Check catalog drift",
        description:
          `Use before paying, or when auditing a catalog, to verify whether a live HTTP 402, x402, or L402 endpoint's price, network, or asset matches its declared /.well-known/x402 manifest, a third-party directory listing, or an expected price. Example input: { "url": "${PUBLIC_URL_EXAMPLE}", "expected_amount": "10000" }. Fetches the live URL without paying and returns drift_detected, declared, live, and mismatches[]. If the live site cannot be reached, the result is check_status could_not_check with a machine-readable failure_reason. Does not move real funds and is not a certification.`,
        inputSchema: {
          url: z
            .string()
            .min(8)
            .max(2048)
            .describe(`Full https URL of the live HTTP 402, x402, or L402 endpoint, for example ${PUBLIC_URL_EXAMPLE}.`),
          expected_amount: z
            .union([z.string().max(128), z.number()])
            .optional()
            .describe('Optional expected price or amount, such as "10000" atomic units or "0.01".'),
          expected_network: z
            .string()
            .max(128)
            .optional()
            .describe('Optional expected payment network, such as "base", "eip155:8453", or "lightning".'),
          expected_asset: z
            .string()
            .max(256)
            .optional()
            .describe('Optional expected asset or currency, such as "USDC", "BTC", or a token contract address.'),
          catalog_url: z
            .string()
            .min(8)
            .max(2048)
            .optional()
            .describe(`Optional https URL of a declared catalog, such as ${PUBLIC_URL_EXAMPLE.replace("/paid", "/.well-known/x402")} or a directory export.`),
          method: z.enum(["GET", "HEAD", "POST"]).optional().describe("HTTP method for the live endpoint. Default GET. POST is sent only when the caller asks for it."),
          json: z.unknown().optional().describe("Optional JSON body for POST, at most 4096 bytes. Credentials are rejected."),
        },
        annotations: { readOnlyHint: true },
      },
      async ({ url, expected_amount, expected_network, expected_asset, catalog_url, method, json }) => {
        try {
          const report = await catalogDrift(
            runtime.fetcher,
            { url, expected_amount, expected_network, expected_asset, catalog_url, method, json },
            runtime.services.now(),
          );
          return { content: [{ type: "text", text: JSON.stringify(report) }] };
        } catch (error) {
          const message = error instanceof SsrfError ? error.message : `The drift check could not be completed. ${PUBLIC_URL_HINT}`;
          return { isError: true, content: [{ type: "text", text: message }] };
        }
      },
    );
    return server;
  }

  async function handle(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const origin = request.headers.origin;
    if (typeof origin === "string" && origin.length > 0 && !originAllowed(origin, runtime.config)) {
      await reply.code(403).type("application/problem+json").send({
        type: "about:blank",
        title: "Origin rejected",
        status: 403,
        detail: "The Origin header is not allowed for /mcp.",
      });
      return;
    }
    const header = request.headers["mcp-session-id"];
    const sessionId = Array.isArray(header) ? header[0] : header;
    if (sessionId && sessions.has(sessionId)) {
      const existing = sessions.get(sessionId);
      if (!existing) return;
      reply.hijack();
      captureRawBody(request, reply);
      await existing.transport.handleRequest(request.raw, reply.raw, request.body);
      return;
    }
    if (request.method !== "POST") {
      await reply.code(400).type("application/problem+json").send({
        type: "about:blank",
        title: "Session required",
        status: 400,
        detail: "POST an initialize request before using GET or DELETE on /mcp.",
      });
      return;
    }
    while (sessions.size >= maxSessions) {
      const oldestId = sessions.keys().next().value;
      if (!oldestId) break;
      const oldest = sessions.get(oldestId);
      sessions.delete(oldestId);
      if (oldest) {
        try {
          await oldest.transport.close();
        } catch {
          // The session is already removed from the map.
        }
      }
    }
    const server = buildServer();
    let transport: StreamableHTTPServerTransport;
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: true,
      onsessioninitialized: (id) => {
        sessions.set(id, { transport, server });
      },
      onsessionclosed: (id) => {
        sessions.delete(id);
      },
    });
    await server.connect(transport);
    reply.hijack();
    captureRawBody(request, reply);
    await transport.handleRequest(request.raw as IncomingMessage, reply.raw as ServerResponse, request.body);
  }

  return {
    handle,
    async close() {
      for (const session of sessions.values()) {
        await session.transport.close();
      }
      sessions.clear();
    },
  };
}

function toBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  return Buffer.from(String(chunk));
}

function captureRawBody(request: FastifyRequest, reply: FastifyReply): void {
  const chunks: Buffer[] = [];
  const raw = reply.raw;
  const originalWrite = raw.write.bind(raw);
  const originalEnd = raw.end.bind(raw);
  raw.write = ((chunk: unknown, encoding?: unknown, cb?: unknown) => {
    if (chunk) chunks.push(toBuffer(chunk));
    return originalWrite(chunk as never, encoding as never, cb as never);
  }) as typeof raw.write;
  raw.end = ((chunk?: unknown, encoding?: unknown, cb?: unknown) => {
    if (chunk) chunks.push(toBuffer(chunk));
    request.capturedPayload = Buffer.concat(chunks).toString("utf8");
    return originalEnd(chunk as never, encoding as never, cb as never);
  }) as typeof raw.end;
}

export function originAllowed(origin: string, config: AppConfig): boolean {
  if (config.mcpAllowedOrigins.includes(origin)) return true;
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]") return true;
    if (config.publicBaseUrl) {
      const allowed = new URL(config.publicBaseUrl);
      return url.origin === allowed.origin;
    }
    return false;
  } catch {
    return false;
  }
}
