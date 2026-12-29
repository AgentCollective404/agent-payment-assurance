import { APP_VERSION, PUBLIC_ORIGIN, REGISTRY_DESCRIPTION } from "./version.js";

export const MCP_TOOLS = [
  {
    name: "scan_endpoint",
    summary: "Use this when you are about to pay an unknown HTTP 402, x402, or L402 API. Fetches the URL once and reports whether the challenge is well-formed. Does not pay.",
  },
  {
    name: "check_catalog_drift",
    summary: "Use this when a live HTTP 402 price, network, or asset should match a declared /.well-known/x402 manifest, a catalog listing, or an expected price. Does not pay.",
  },
  {
    name: "start_simulator_run",
    summary: "Use this when you need to test payment-failure handling before real funds. Returns mock scenario URLs. No bitcoin or USDC moves.",
  },
  {
    name: "get_readiness_report",
    summary: "Use this after exercising a simulator run. Returns the signed readiness report. Set finish true to grade the run. Not a certification.",
  },
] as const;

export function registryServer(): Record<string, unknown> {
  return {
    $schema: "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
    name: "io.github.AgentCollective404/agent-payment-assurance",
    title: "Agent Payment Assurance",
    description: REGISTRY_DESCRIPTION,
    version: APP_VERSION,
    websiteUrl: PUBLIC_ORIGIN,
    repository: {
      url: "https://github.com/AgentCollective404/agent-payment-assurance",
      source: "github",
    },
    icons: [
      {
        src: `${PUBLIC_ORIGIN}/icon.png`,
        mimeType: "image/png",
        sizes: ["256x256"],
      },
    ],
    remotes: [
      {
        type: "streamable-http",
        url: `${PUBLIC_ORIGIN}/mcp`,
      },
    ],
  };
}

/** Official Server Card: identity and transport only. Tools stay on tools/list. */
export function serverCard(): Record<string, unknown> {
  return {
    $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
    name: "io.github.AgentCollective404/agent-payment-assurance",
    title: "Agent Payment Assurance",
    description: REGISTRY_DESCRIPTION,
    version: APP_VERSION,
    websiteUrl: PUBLIC_ORIGIN,
    repository: {
      url: "https://github.com/AgentCollective404/agent-payment-assurance",
      source: "github",
    },
    icons: [
      {
        src: `${PUBLIC_ORIGIN}/icon.png`,
        mimeType: "image/png",
        sizes: ["256x256"],
      },
    ],
    remotes: [
      {
        type: "streamable-http",
        url: `${PUBLIC_ORIGIN}/mcp`,
        supportedProtocolVersions: ["2025-11-25"],
      },
    ],
  };
}

/** Well-known card for agents that still look under /.well-known. Includes a tools summary. */
export function wellKnownServerCard(): Record<string, unknown> {
  return {
    ...serverCard(),
    mcp_url: `${PUBLIC_ORIGIN}/mcp`,
    transport: "streamable-http",
    authentication: "none",
    tools: MCP_TOOLS,
  };
}

export function renderRobots(): string {
  return [
    "User-agent: *",
    "Allow: /",
    "Allow: /llms.txt",
    "Allow: /skill.md",
    "Allow: /openapi.json",
    "Allow: /mcp",
    "Allow: /mcp/server-card",
    "Allow: /.well-known/mcp.json",
    "Allow: /.well-known/mcp/server-card.json",
    "Allow: /icon.png",
    "",
  ].join("\n");
}
