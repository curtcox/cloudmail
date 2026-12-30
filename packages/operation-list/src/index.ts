export interface OperationInput {
  readonly properties?: Readonly<Record<string, object>>;
  readonly required?: readonly string[];
  readonly [keyword: string]: unknown;
}

export interface OperationRequest {
  readonly method: string;
  readonly path: string;
  readonly input: OperationInput;
}

export interface OpenApiParameter {
  readonly name: string;
  readonly in: "path" | "query" | "header" | "cookie";
  readonly required: boolean;
  readonly schema: object;
}

export interface RequestOptions {
  /** Service-owned parameters, such as a dry-run query flag or an idempotency header. */
  readonly extraParameters?: readonly OpenApiParameter[];
  /** By default a body is required only if it contains a required field. */
  readonly requireBody?: boolean;
}

export interface OpenApiRequest {
  parameters?: OpenApiParameter[];
  requestBody?: {
    required: boolean;
    content: { "application/json": { schema: OperationInput } };
  };
}

const PATH_PARAM = /\{(\w+)\}/g;

/** Project an operation's input onto its OpenAPI path, query and JSON body. */
export function openApiRequest(operation: OperationRequest, options: RequestOptions = {}): OpenApiRequest {
  const { input, method, path } = operation;
  const { properties = {}, required = [] } = input;
  const pathNames = new Set(Array.from(path.matchAll(PATH_PARAM), ([, name]) => name!));
  const fields = Object.entries(properties).filter(([name]) => !pathNames.has(name));
  const bodyless = method === "GET" || method === "DELETE";
  const parameters: OpenApiParameter[] = Array.from(pathNames, (name) => ({
    name, in: "path", required: true, schema: properties[name] ?? { type: "string" },
  }));
  if (bodyless) {
    for (const [name, schema] of fields) {
      parameters.push({ name, in: "query", required: required.includes(name), schema });
    }
  }
  parameters.push(...(options.extraParameters ?? []));

  const request: OpenApiRequest = {};
  if (parameters.length) request.parameters = parameters;
  if (!bodyless && fields.length) {
    const bodyRequired = required.filter((name) => !pathNames.has(name));
    request.requestBody = {
      required: options.requireBody ?? bodyRequired.length > 0,
      content: {
        "application/json": {
          schema: { ...input, properties: Object.fromEntries(fields), required: bodyRequired },
        },
      },
    };
  }
  return request;
}
