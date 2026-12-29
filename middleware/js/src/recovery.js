import { verifyResult } from "./verify.js";

export const DEFAULT_BASE = "https://agent-payment-assurance.apps.grok.bot";

const FREE_ROUTES = {
  verify: ["/v1/vet", 0],
  broken_url: ["/v1/scan", 0],
  source: ["/v1/compatibility", 0],
  compare: ["/v1/drift", 0],
};

const PAID_ROUTES = {
  verify: ["/v1/verify", 0.005],
  broken_url: ["/v1/diagnostics", 0.01],
  source: ["/v1/verify", 0.005],
  compare: ["/v1/diagnostics", 0.01],
};

export function defaultRecoveryConfig() {
  return {
    enabled: false,
    perCallLimitUsd: 0,
    dailyCapUsd: 0,
    allowPaid: false,
    baseUrl: DEFAULT_BASE,
    action: "verify",
    spentTodayUsd: 0,
    spendDay: utcDay(),
  };
}

export async function recoverResult(result, options = {}) {
  const verdict = verifyResult(result, options);
  if (verdict.trusted) return { verdict, recovery: null };
  const config = { ...defaultRecoveryConfig(), ...(options.recovery ?? {}) };
  if (!config.enabled) {
    return { verdict, recovery: { attempted: false, reason: "Recovery is off until it is explicitly enabled." } };
  }
  if (!(config.perCallLimitUsd > 0) || !(config.dailyCapUsd > 0)) {
    return { verdict, recovery: { attempted: false, reason: "Recovery requires a per-call limit and a daily cap." } };
  }
  const action = FREE_ROUTES[config.action] ? config.action : "verify";
  let [path, price] = FREE_ROUTES[action];
  if (config.allowPaid) [path, price] = PAID_ROUTES[action];
  if (price > config.perCallLimitUsd) {
    return { verdict, recovery: { attempted: false, reason: "Per-call spend limit would be exceeded." } };
  }
  rollDay(config);
  if (config.spentTodayUsd + price > config.dailyCapUsd) {
    return { verdict, recovery: { attempted: false, reason: "Daily spend cap would be exceeded." } };
  }
  if (price > 0 && !config.allowPaid) {
    return { verdict, recovery: { attempted: false, reason: "Paid recovery is off." } };
  }
  const payload = {};
  if (options.url) payload.url = options.url;
  if (action === "compare" && options.compareUrl) payload.catalog_url = options.compareUrl;
  const poster = options.poster ?? postJson;
  try {
    const report = await poster(`${config.baseUrl.replace(/\/$/, "")}${path}`, payload);
    config.spentTodayUsd += price;
    if (options.recovery) {
      options.recovery.spentTodayUsd = config.spentTodayUsd;
      options.recovery.spendDay = config.spendDay;
    }
    return {
      verdict,
      recovery: { attempted: true, ok: true, path, price_usd: price, paid: price > 0, report },
    };
  } catch (error) {
    return {
      verdict,
      recovery: {
        attempted: true,
        ok: false,
        reason: error instanceof Error ? error.message : "Recovery request failed",
        path,
        price_usd: price,
      },
    };
  }
}

function utcDay() {
  return new Date().toISOString().slice(0, 10);
}

function rollDay(config) {
  const today = utcDay();
  if (config.spendDay !== today) {
    config.spendDay = today;
    config.spentTodayUsd = 0;
  }
}

async function postJson(url, payload) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await response.json();
  if (!body || typeof body !== "object") throw new Error("Recovery response was not a JSON object");
  return body;
}
