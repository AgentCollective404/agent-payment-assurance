import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { quickScan } from "../checks.js";
import type { AppConfig } from "../config.js";
import { createLabRun, finishLabRun, type LabServices } from "../lab/engine.js";
import type { ChallengeFetcher } from "../scan/fetch.js";
import { SsrfError } from "../http/errors.js";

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
    const server = new McpServer({ name: "agent-payment-assurance", version: "4.0.0" });
    server.registerTool(
      "scan_endpoint",
      {
        title: "Scan endpoint",
        description:
          "Fetch a URL the caller supplies and report whether its HTTP 402 challenge is well-formed. Does not pay. Does not decide that the endpoint is safe to pay.",
        inputSchema: {
          url: z
            .string()
            .min(8)
            .max(2048)
            .describe("Full http(s) URL of the endpoint to check for a well-formed HTTP 402 / L402 payment challenge."),
        },
        annotations: { readOnlyHint: true },
      },
      async ({ url }) => {
        try {
          const report = await quickScan(runtime.fetcher, url, runtime.services.now());
          return { content: [{ type: "text", text: JSON.stringify(report) }] };
        } catch (error) {
          const message = error instanceof SsrfError ? error.message : "The scan could not be completed.";
          return { isError: true, content: [{ type: "text", text: message }] };
        }
      },
    );
    server.registerTool(
      "start_simulator_run",
      {
        title: "Start simulator run",
        description:
          "Create a simulated payment-failure lab run and return scenario URLs. No bitcoin moves. The caller exercises the URLs with its own client and its own spend limit.",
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
          "Return the signed readiness report for a lab run. Set finish to true to grade the run first. The report covers observed behavior with simulated funds. It is not a certification.",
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
