import { ERRORS, type ErrorCode } from "@cloudmail/spec";

/** A typed error (spec/errors.json): every surface reports it as { error: { code, message, ... } }. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly detail: Record<string, unknown>;
  constructor(code: ErrorCode, message: string, detail: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
    this.status = ERRORS[code].status;
  }
  toJSON() {
    return { error: { ...this.detail, code: this.code, message: this.message } };
  }
}

export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  console.error("unexpected error", e);
  return new ApiError("internal", "unexpected error; it has been logged");
}
