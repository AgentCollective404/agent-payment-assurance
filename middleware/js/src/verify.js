import { validateSchema } from "./schema.js";

export function verifyResult(result, options = {}) {
  const checks = [];
  const problems = [];
  const status = statusOf(result);
  const body = bodyOf(result);
  const requiredFields = options.requiredFields ?? [];

  checks.push("http_status");
  if (status != null && (status < 200 || status >= 300)) {
    problems.push(`HTTP status ${status} is an error`);
  }

  checks.push("valid_json");
  const parsed = parseJson(body);
  if (parsed.problem) problems.push(parsed.problem);
  const payload = parsed.value;

  if (requiredFields.length > 0) {
    checks.push("required_fields");
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      problems.push("Result body is not an object, so required fields cannot be checked");
    } else {
      for (const field of requiredFields) {
        if (!(field in payload)) problems.push(`Missing required field: ${field}`);
      }
    }
  }

  checks.push("unexpected_empty");
  if (!options.allowEmpty && isEmpty(payload)) {
    problems.push("Unexpected empty result");
  } else if (!options.allowEmpty && payload && typeof payload === "object" && !Array.isArray(payload)) {
    for (const field of requiredFields) {
      if (field in payload && isEmpty(payload[field])) problems.push(`Unexpected empty value: ${field}`);
    }
  }

  if (options.schema) {
    checks.push("json_schema");
    if (payload == null) problems.push("JSON Schema validation needs a parsed body");
    else problems.push(...validateSchema(payload, options.schema));
  }

  return { trusted: problems.length === 0, checks, problems };
}

export function wrapResult(fn, options = {}) {
  return async (...args) => {
    const result = await fn(...args);
    return { result, verdict: verifyResult(result, options) };
  };
}

function statusOf(result) {
  if (!result || typeof result !== "object") return null;
  for (const key of ["status", "status_code", "statusCode", "http_status"]) {
    if (typeof result[key] === "number") return result[key];
  }
  return null;
}

function bodyOf(result) {
  if (!result || typeof result !== "object") return result;
  for (const key of ["body", "json", "data", "content"]) {
    if (key in result) return result[key];
  }
  return result;
}

function parseJson(body) {
  if (body == null || typeof body === "object" || typeof body === "number" || typeof body === "boolean") {
    return { value: body, problem: null };
  }
  if (typeof body === "string") {
    const text = body.trim();
    if (!text) return { value: body, problem: null };
    try {
      return { value: JSON.parse(text), problem: null };
    } catch {
      if (text.startsWith("{") || text.startsWith("[")) {
        return { value: null, problem: "Result body is not valid JSON" };
      }
      return { value: body, problem: null };
    }
  }
  return { value: body, problem: null };
}

function isEmpty(value) {
  if (value == null) return true;
  if (typeof value === "string" && value.trim() === "") return true;
  if (Array.isArray(value) && value.length === 0) return true;
  if (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0) return true;
  return false;
}
