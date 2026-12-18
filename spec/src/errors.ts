import errors from "../errors.json" with { type: "json" };

export type ErrorCode = keyof typeof errors;
export const ERRORS: Record<ErrorCode, { status: number; title: string }> = errors;

/** The body every error response has (REST, MCP tool errors and CLI output). */
export interface ErrorBody {
  error: { code: ErrorCode; message: string; [k: string]: unknown };
}
