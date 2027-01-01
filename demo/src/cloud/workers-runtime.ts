// Stands in for the "cloudflare:workers" module (aliased in vite.config.ts).
class Entrypoint {
  protected ctx: unknown;
  protected env: unknown;
  constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; }
}
export class DurableObject extends Entrypoint {}
export class WorkerEntrypoint extends Entrypoint {}
