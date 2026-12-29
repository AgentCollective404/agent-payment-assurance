export function validateSchema(value, schema, path = "$") {
  const problems = [];
  const expected = schema?.type;
  if (expected && !matchesType(value, expected)) {
    problems.push(`${path} expected type ${expected}`);
    return problems;
  }
  if (Array.isArray(schema?.enum) && !schema.enum.includes(value)) {
    problems.push(`${path} is not one of the allowed values`);
  }
  if (expected === "object" || (expected == null && value && typeof value === "object" && !Array.isArray(value))) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return problems;
    for (const field of schema.required ?? []) {
      if (!(field in value)) problems.push(`Missing required field: ${field}`);
    }
    const properties = schema.properties ?? {};
    for (const [key, child] of Object.entries(properties)) {
      if (key in value) problems.push(...validateSchema(value[key], child, `${path}.${key}`));
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in properties)) problems.push(`Unexpected field: ${key}`);
      }
    }
  }
  if ((expected === "array" || (expected == null && Array.isArray(value))) && Array.isArray(value) && schema.items) {
    value.forEach((item, index) => {
      problems.push(...validateSchema(item, schema.items, `${path}[${index}]`));
    });
  }
  return problems;
}

function matchesType(value, expected) {
  if (expected === "object") return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  if (expected === "array") return Array.isArray(value);
  if (expected === "string") return typeof value === "string";
  if (expected === "integer") return Number.isInteger(value);
  if (expected === "number") return typeof value === "number" && Number.isFinite(value);
  if (expected === "boolean") return typeof value === "boolean";
  if (expected === "null") return value === null;
  return true;
}
