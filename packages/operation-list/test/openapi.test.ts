import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { OPERATIONS, openApi } from "../../../spec/src/operations.ts";
import { openApiRequest, type OpenApiRequest, type OperationRequest, type RequestOptions } from "../src/index.ts";

type NamedOperation = OperationRequest & { name: string };
type OpenApiDocument = { paths: Record<string, Record<string, OpenApiRequest>> };
const docsOptions = { serverUrl: "https://example.test", version: "0.0.0" };

function compareRequests<T extends NamedOperation>(
  operations: readonly T[],
  document: OpenApiDocument,
  optionsFor: (op: T) => RequestOptions,
): void {
  assert.ok(operations.length > 0);
  for (const op of operations) {
    const existing = document.paths[op.path]?.[op.method.toLowerCase()];
    assert.ok(existing, `Missing OpenAPI operation ${op.name}`);
    const { parameters, requestBody } = existing;
    assert.deepEqual(openApiRequest(op, optionsFor(op)), {
      ...(parameters === undefined ? {} : { parameters }),
      ...(requestBody === undefined ? {} : { requestBody }),
    }, op.name);
  }
}

test("matches every cloudmail OpenAPI request", (context) => {
  compareRequests(OPERATIONS, openApi(docsOptions) as OpenApiDocument, (op) => ({
    requireBody: true,
    extraParameters: [
      ...(op.dryRun ? [{ name: "dry_run", in: "query" as const, required: false, schema: { type: "boolean" } }] : []),
      ...(op.name === "send_message" ? [{ name: "Idempotency-Key", in: "header" as const, required: false, schema: { type: "string", maxLength: 200 } }] : []),
    ],
  }));
  context.diagnostic(`Compared ${OPERATIONS.length} cloudmail operations.`);
});

const todospace = process.env.TODOSPACE_DIR;
test("matches every todospace OpenAPI request", {
  skip: !todospace && "Set TODOSPACE_DIR to a todospace checkout.",
}, async (context) => {
  assert.ok(todospace);
  const source = (name: string) => pathToFileURL(resolve(todospace, "spec/src", name)).href;
  const [{ OPERATIONS: operations }, { openApi: published }, wire] = await Promise.all([
    import(source("operations.ts")), import(source("openapi.ts")), import(source("wire.ts")),
  ]);
  const typedOperations: readonly (NamedOperation & { dryRun?: boolean; readOnly?: boolean })[] = operations;
  compareRequests(typedOperations, published(operations, docsOptions) as OpenApiDocument, (op) => ({
    extraParameters: [
      ...(wire.acceptsDryRun(op) ? [{ name: "dry_run", in: "query" as const, required: false, schema: wire.RESERVED_PARAMS.dry_run }] : []),
      ...(wire.acceptsIdempotencyKey(op) ? [{ name: wire.IDEMPOTENCY_HEADER, in: "header" as const, required: false, schema: wire.IDEMPOTENCY_KEY_SCHEMA }] : []),
    ],
  }));
  context.diagnostic(`Compared ${typedOperations.length} todospace operations.`);
});

test("uses a string fallback for a missing path schema and omits an empty body", () => {
  assert.deepEqual(openApiRequest({ method: "POST", path: "/examples/{id}", input: {} }), {
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
  });
});

test("preserves input schema keywords and separates path and body requirements", () => {
  const input = {
    type: "object",
    properties: { id: { type: "string" }, label: { type: "string" } },
    required: ["id"],
    additionalProperties: false,
  };
  const op = { method: "PATCH", path: "/examples/{id}", input };
  const request = openApiRequest(op);
  assert.deepEqual(request.requestBody, {
    required: false,
    content: { "application/json": {
      schema: { ...input, properties: { label: input.properties.label }, required: [] },
    } },
  });
  assert.equal(openApiRequest(op, { requireBody: true }).requestBody?.required, true);
  assert.deepEqual(input.required, ["id"]);
});
