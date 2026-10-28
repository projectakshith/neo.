/**
 * Google's `Schema` proto (Antigravity / Generative Language API) accepts only a
 * small subset of JSON Schema. Keywords such as `const`, `patternProperties`,
 * `$schema` or `additionalProperties` fail the whole request with
 * `Unknown name "const" ... Cannot find field`, which is what agents that emit
 * full JSON Schema (pi, opencode, Claude Code, ...) hit on every tool call.
 *
 * `toGeminiSchema` rewrites a JSON Schema tree into the subset the upstream
 * understands, preserving the constraints that can be expressed.
 */

type Json = Record<string, unknown>;

const MAX_DEPTH = 32;

const SCALAR_KEYS = [
  "format",
  "title",
  "description",
  "nullable",
  "default",
  "minItems",
  "maxItems",
  "minProperties",
  "maxProperties",
  "minLength",
  "maxLength",
  "pattern",
  "minimum",
  "maximum",
  "propertyOrdering",
  "example",
] as const;

/* Lowercase on purpose: Google's parser accepts either casing, while the
 * Anthropic upstream validates these schemas as draft 2020-12. */
const TYPE_NAMES: Record<string, string> = {
  string: "string",
  number: "number",
  integer: "integer",
  boolean: "boolean",
  array: "array",
  object: "object",
  null: "null",
};

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function geminiType(value: unknown): string | undefined {
  if (typeof value === "string") return TYPE_NAMES[value.toLowerCase()] ?? value.toLowerCase();
  if (Array.isArray(value)) {
    const concrete = value.find((entry) => typeof entry === "string" && entry !== "null");
    return concrete === undefined ? undefined : geminiType(concrete);
  }
  return undefined;
}

function inferType(value: unknown): string | undefined {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  switch (typeof value) {
    case "string":
      return "string";
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "object":
      return "object";
    default:
      return undefined;
  }
}

/** Merge `allOf` branches: Gemini has no keyword for intersection. */
function mergeAllOf(source: Json): Json {
  const branches = source.allOf;
  if (!Array.isArray(branches)) return source;

  const merged: Json = { ...source };
  delete merged.allOf;
  const properties: Json = isObject(merged.properties) ? { ...merged.properties } : {};
  const required = new Set<string>(
    Array.isArray(merged.required) ? merged.required.filter((v): v is string => typeof v === "string") : []
  );

  for (const branch of branches) {
    if (!isObject(branch)) continue;
    if (isObject(branch.properties)) Object.assign(properties, branch.properties);
    if (Array.isArray(branch.required)) {
      for (const name of branch.required) if (typeof name === "string") required.add(name);
    }
    for (const [key, value] of Object.entries(branch)) {
      if (key === "properties" || key === "required" || key === "allOf") continue;
      if (merged[key] === undefined) merged[key] = value;
    }
  }

  if (Object.keys(properties).length > 0) merged.properties = properties;
  if (required.size > 0) merged.required = [...required];
  return merged;
}

/** Gemini knows `anyOf` only; `oneOf`/`const` need translation. */
function normalizeKeywords(input: Json): Json {
  let source = mergeAllOf(input);

  if (source.const !== undefined) {
    const { const: constValue, ...rest } = source;
    source = { ...rest, enum: source.enum ?? [constValue] };
  }

  if (Array.isArray(source.oneOf)) {
    const { oneOf, ...rest } = source;
    const existing = Array.isArray(rest.anyOf) ? rest.anyOf : [];
    source = { ...rest, anyOf: [...existing, ...oneOf] };
  }

  const exclusiveMinimum = source.exclusiveMinimum;
  if (typeof exclusiveMinimum === "number" && source.minimum === undefined) source.minimum = exclusiveMinimum;
  const exclusiveMaximum = source.exclusiveMaximum;
  if (typeof exclusiveMaximum === "number" && source.maximum === undefined) source.maximum = exclusiveMaximum;

  return source;
}

export function toGeminiSchema(input: unknown, depth = 0): Json {
  if (!isObject(input) || depth > MAX_DEPTH) return {};

  const source = normalizeKeywords(input);
  const out: Json = {};

  for (const key of SCALAR_KEYS) {
    if (source[key] !== undefined) out[key] = source[key];
  }

  const type = geminiType(source.type);
  if (type) out.type = type;
  if (Array.isArray(source.type) && source.type.includes("null")) out.nullable = true;

  if (isObject(source.properties)) {
    const properties: Json = {};
    for (const [name, schema] of Object.entries(source.properties)) {
      properties[name] = toGeminiSchema(schema, depth + 1);
    }
    if (Object.keys(properties).length > 0) out.properties = properties;
  }

  if (Array.isArray(source.required) && isObject(out.properties)) {
    /* required must name a declared property to stay valid draft 2020-12. */
    const required = source.required.filter(
      (v): v is string => typeof v === "string" && Object.prototype.hasOwnProperty.call(out.properties, v)
    );
    if (required.length > 0) out.required = required;
  }

  const items = Array.isArray(source.items) ? source.items[0] : source.items;
  if (isObject(items)) out.items = toGeminiSchema(items, depth + 1);

  if (Array.isArray(source.anyOf)) {
    const anyOf = source.anyOf.filter(isObject).map((schema) => toGeminiSchema(schema, depth + 1));
    if (anyOf.length > 0) out.anyOf = anyOf;
  }

  /* Enums stay typed: stringified numbers break draft 2020-12 validation. */
  if (Array.isArray(source.enum) && source.enum.length > 0) {
    const values = source.enum;
    const allStrings = values.every((value) => typeof value === "string");
    if (allStrings) {
      out.enum = values as string[];
    }
    out.type ??= inferType(values[0]);
  }

  if (out.type === undefined) {
    if (out.properties !== undefined) out.type = "object";
    else if (out.items !== undefined) out.type = "array";
  }

  return out;
}
