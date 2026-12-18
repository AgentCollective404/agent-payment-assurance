#!/usr/bin/env node

const SECRET_ENV = ["WALLET_SEED", "WALLET_MNEMONIC", "MNEMONIC", "LND_SEED", "NODE_SEED", "XPRV", "WALLET_PRIVATE_KEY"];

export type Io = {
  log: (line: string) => void;
  err: (line: string) => void;
  fetch: typeof fetch;
};

export async function runCli(argv: string[], env: NodeJS.ProcessEnv = process.env, io: Io = defaultIo()): Promise<number> {
  const [command, ...rest] = argv;
  const json = rest.includes("--json") || argv.includes("--json");
  const args = rest.filter((arg) => arg !== "--json");
  if (secretPresent(env)) {
    emit(io, json, { ok: false, error: "wallet_secret_present", detail: "This CLI does not accept wallet seeds or private keys." });
    return 3;
  }
  if (command === "doctor") return doctor(io, json);
  if (command === "check") return check(args[0], io, json);
  if (command === "test") return labTest(args, env, io, json);
  if (command === "report") return report(args, env, io, json);
  if (command === "verify") return verify(args, env, io, json);
  io.err("Commands: doctor, check <url>, test, report --run <id>, verify <file>. This CLI never spends.");
  return 2;
}

function doctor(io: Io, json: boolean): number {
  emit(io, json, {
    ok: true,
    tool: "agent-payment-assurance-doctor",
    spends: false,
    collects_wallet_credentials: false,
    checks: ["l402_header_shape", "no_wallet_secret_in_env", "refuses_unattended_payment"],
  });
  return 0;
}

async function check(url: string | undefined, io: Io, json: boolean): Promise<number> {
  if (!url) {
    emit(io, json, { ok: false, error: "url_required" });
    return 2;
  }
  let response: Response;
  try {
    response = await io.fetch(url, { headers: { accept: "application/json" } });
  } catch {
    emit(io, json, { ok: false, error: "fetch_failed", url });
    return 1;
  }
  const header = response.headers.get("www-authenticate");
  const parsed = parseL402(header);
  const body = {
    ok: response.status === 402 && parsed.ok,
    url,
    http_status: response.status,
    l402: parsed,
    spends: false,
  };
  emit(io, json, body);
  if (response.status !== 402) return 1;
  return parsed.ok ? 0 : 1;
}

async function labTest(args: string[], env: NodeJS.ProcessEnv, io: Io, json: boolean): Promise<number> {
  const live = args.includes("--live");
  const authorized = args.includes("--i-authorize-payment");
  const server = flag(args, "--server") ?? env.TAVERN_URL;
  if (!server) {
    emit(io, json, { ok: false, error: "server_required", detail: "Pass --server or set TAVERN_URL." });
    return 2;
  }
  if (live && !authorized) {
    emit(io, json, {
      ok: false,
      error: "authorization_required",
      detail: "A live payment test needs --i-authorize-payment. No invoice was requested and nothing was spent.",
    });
    return 2;
  }
  if (live) {
    const response = await io.fetch(`${trim(server)}/v1/live-test`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: "{}",
    });
    const payload = await response.json().catch(() => null);
    emit(io, json, {
      ok: response.status === 402,
      http_status: response.status,
      invoice: payload && typeof payload === "object" && "l402" in payload ? (payload as { l402?: { invoice?: string } }).l402?.invoice ?? null : null,
      detail: "The invoice is printed for the operator. This CLI did not pay it.",
      spends: false,
    });
    return response.status === 402 ? 0 : 1;
  }
  const { runSampleLab } = await import("../../src/client/sample-agent.js");
  const { report } = await runSampleLab(server, undefined, io.fetch);
  const score = report.score as { passed?: number; total?: number };
  const passed = score.passed === 10 && score.total === 10;
  emit(io, json, { ok: passed, score, spends: false });
  return passed ? 0 : 1;
}

async function report(args: string[], env: NodeJS.ProcessEnv, io: Io, json: boolean): Promise<number> {
  const server = flag(args, "--server") ?? env.TAVERN_URL;
  const run = flag(args, "--run");
  if (!server || !run) {
    emit(io, json, { ok: false, error: "usage", detail: "tavern report --server <url> --run <id>" });
    return 2;
  }
  const response = await io.fetch(`${trim(server)}/v1/lab/runs/${run}/report`, { headers: { accept: "application/json" } });
  const payload = await response.json().catch(() => null);
  emit(io, json, { ok: response.status === 200, http_status: response.status, report: payload });
  return response.status === 200 ? 0 : 1;
}

async function verify(args: string[], env: NodeJS.ProcessEnv, io: Io, json: boolean): Promise<number> {
  const file = args.find((arg) => !arg.startsWith("--"));
  const server = flag(args, "--server") ?? env.TAVERN_URL;
  if (!file || !server) {
    emit(io, json, { ok: false, error: "usage", detail: "tavern verify <file> --server <url>" });
    return 2;
  }
  const { readFile } = await import("node:fs/promises");
  const document = JSON.parse(await readFile(file, "utf8")) as unknown;
  const response = await io.fetch(`${trim(server)}/v1/reports/verify`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(document),
  });
  const payload = (await response.json()) as { valid?: boolean };
  emit(io, json, payload);
  return payload.valid === true ? 0 : 1;
}

function parseL402(header: string | null): { ok: boolean; macaroon: boolean; invoice: boolean } {
  if (!header || !/^L402\b/i.test(header)) return { ok: false, macaroon: false, invoice: false };
  const macaroon = /(?:macaroon|token)="([^"]+)"/i.exec(header)?.[1] ?? "";
  const invoice = /invoice="([^"]+)"/i.exec(header)?.[1] ?? "";
  return { ok: macaroon.length > 0 && invoice.length > 0, macaroon: macaroon.length > 0, invoice: invoice.length > 0 };
}

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function secretPresent(env: NodeJS.ProcessEnv): boolean {
  return SECRET_ENV.some((key) => typeof env[key] === "string" && env[key]!.length > 0);
}

function emit(io: Io, json: boolean, value: unknown): void {
  io.log(json ? JSON.stringify(value) : typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

function trim(value: string): string {
  return value.replace(/\/$/, "");
}

function defaultIo(): Io {
  return { log: (line) => console.log(line), err: (line) => console.error(line), fetch };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
