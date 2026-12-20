// A small JSON Schema subset: enough to describe every operation's input once, publish it as
// OpenAPI and MCP tool schemas, and validate requests the same way on every surface.

export type JsonSchema = {
  type?: "string" | "integer" | "number" | "boolean" | "object" | "array";
  description?: string;
  enum?: readonly (string | number)[];
  const?: unknown;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
  format?: string;
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  default?: unknown;
  $ref?: string;
  oneOf?: JsonSchema[];
  [k: string]: unknown;
};

type Opts = Omit<JsonSchema, "type">;

export const s = {
  str: (o: Opts = {}): JsonSchema => ({ type: "string", ...o }),
  int: (o: Opts = {}): JsonSchema => ({ type: "integer", ...o }),
  num: (o: Opts = {}): JsonSchema => ({ type: "number", ...o }),
  bool: (o: Opts = {}): JsonSchema => ({ type: "boolean", ...o }),
  arr: (items: JsonSchema, o: Opts = {}): JsonSchema => ({ type: "array", items, ...o }),
  enum: (values: readonly string[], o: Opts = {}): JsonSchema => ({ type: "string", enum: values, ...o }),
  /** An object; keys ending in "?" are optional. */
  obj: (props: Record<string, JsonSchema>, o: Opts = {}): JsonSchema => {
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const [k, v] of Object.entries(props)) {
      const opt = k.endsWith("?");
      const name = opt ? k.slice(0, -1) : k;
      properties[name] = v;
      if (!opt) required.push(name);
    }
    return { type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false, ...o };
  },
  any: (o: Opts = {}): JsonSchema => ({ ...o }),
};

export interface SchemaProblem { path: string; message: string }

/**
 * Validate a value and coerce strings from query parameters into the declared scalar types.
 * Returns the coerced value and every problem found.
 */
export function validate(schema: JsonSchema, value: unknown, opts: { coerce?: boolean } = {}, path = ""): { value: unknown; problems: SchemaProblem[] } {
  const problems: SchemaProblem[] = [];
  const at = path || "(input)";
  let v = value;
  if (opts.coerce && typeof v === "string") {
    if (schema.type === "integer" || schema.type === "number") { const n = Number(v); if (v.trim() !== "" && Number.isFinite(n)) v = n; }
    else if (schema.type === "boolean") { if (v === "true" || v === "1") v = true; else if (v === "false" || v === "0") v = false; }
    else if (schema.type === "array" && schema.items?.type !== "object") v = v === "" ? [] : v.split(",");
  }
  if (schema.const !== undefined && v !== schema.const) problems.push({ path: at, message: `must be ${JSON.stringify(schema.const)}` });
  switch (schema.type) {
    case "string":
      if (typeof v !== "string") { problems.push({ path: at, message: "must be a string" }); break; }
      if (schema.minLength !== undefined && v.length < schema.minLength) problems.push({ path: at, message: `must be at least ${schema.minLength} characters` });
      if (schema.maxLength !== undefined && v.length > schema.maxLength) problems.push({ path: at, message: `must be at most ${schema.maxLength} characters` });
      if (schema.pattern && !new RegExp(schema.pattern).test(v)) problems.push({ path: at, message: `must match ${schema.pattern}` });
      if (schema.enum && !schema.enum.includes(v)) problems.push({ path: at, message: `must be one of ${schema.enum.join(", ")}` });
      break;
    case "integer":
    case "number":
      if (typeof v !== "number" || !Number.isFinite(v) || (schema.type === "integer" && !Number.isInteger(v))) { problems.push({ path: at, message: `must be ${schema.type === "integer" ? "an integer" : "a number"}` }); break; }
      if (schema.minimum !== undefined && v < schema.minimum) problems.push({ path: at, message: `must be at least ${schema.minimum}` });
      if (schema.maximum !== undefined && v > schema.maximum) problems.push({ path: at, message: `must be at most ${schema.maximum}` });
      break;
    case "boolean":
      if (typeof v !== "boolean") problems.push({ path: at, message: "must be true or false" });
      break;
    case "array": {
      if (!Array.isArray(v)) { problems.push({ path: at, message: "must be a list" }); break; }
      if (schema.minItems !== undefined && v.length < schema.minItems) problems.push({ path: at, message: `must have at least ${schema.minItems} items` });
      if (schema.maxItems !== undefined && v.length > schema.maxItems) problems.push({ path: at, message: `must have at most ${schema.maxItems} items` });
      if (schema.items) v = v.map((x, i) => { const r = validate(schema.items!, x, opts, `${path}[${i}]`); problems.push(...r.problems); return r.value; });
      break;
    }
    case "object": {
      if (typeof v !== "object" || v === null || Array.isArray(v)) { problems.push({ path: at, message: "must be an object" }); break; }
      const out: Record<string, unknown> = {};
      const obj = v as Record<string, unknown>;
      for (const k of schema.required ?? []) if (obj[k] === undefined) problems.push({ path: path ? `${path}.${k}` : k, message: "is required" });
      for (const [k, x] of Object.entries(obj)) {
        if (x === undefined) continue;
        const ps = schema.properties?.[k];
        const extra = typeof schema.additionalProperties === "object" ? schema.additionalProperties : null;
        if (!ps && !extra) {
          if (schema.additionalProperties === false) problems.push({ path: path ? `${path}.${k}` : k, message: "is not a known field" });
          else out[k] = x;
          continue;
        }
        const r = validate((ps ?? extra)!, x, opts, path ? `${path}.${k}` : k);
        problems.push(...r.problems);
        out[k] = r.value;
      }
      v = out;
      break;
    }
    case undefined:
      break;
  }
  return { value: v, problems };
}
