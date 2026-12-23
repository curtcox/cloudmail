export interface Report {
  id: string; app: string; version: string; time: string; page?: string; note: string;
  client: Record<string, string | boolean>;
  steps: { t: string; what: string; detail?: Record<string, string | number | boolean> }[];
  errors: { t: string; name: string; message: string; stack?: string }[];
  requests: { t: string; method: string; path: string; status?: number; code?: string }[];
}
export interface ReporterOptions {
  app: string;
  version?: string;
  topic?: string | null;
  key?: { kty: "EC"; crv: "P-256"; x: string; y: string } | null;
  relay?: string;
  page?: () => string;
}
export class Reporter {
  constructor(options: ReporterOptions);
  readonly enabled: boolean;
  configure(options: Partial<ReporterOptions>): void;
  step(what: string, detail?: Record<string, string | number | boolean | null | undefined>): void;
  error(error: unknown): void;
  request(request: { method?: string; url: string; status?: number; code?: string | null }): void;
  build(note?: string): { id: string; text: string; report: Report };
}
export interface DialogOptions { readers?: string; days?: number }
export function openReportDialog(reporter: Reporter, options?: DialogOptions): Promise<string | null>;
export function offerReport(reporter: Reporter, options?: DialogOptions): void;
