// D1 on SQLite's own WebAssembly build: the same engine D1 runs, FTS5 included.
import sqlite3InitModule, { type BindingSpec, type Database, type Sqlite3Static } from "@sqlite.org/sqlite-wasm";

type Row = Record<string, unknown>;

class Statement {
  readonly db: LocalD1;
  readonly sql: string;
  readonly params: unknown[];
  constructor(db: LocalD1, sql: string, params: unknown[] = []) { this.db = db; this.sql = sql; this.params = params; }
  bind(...params: unknown[]) { return new Statement(this.db, this.sql, params); }
  async all() { return this.db.execute(this); }
  async run() { return this.db.execute(this); }
  async first(column?: string) {
    const row = this.db.execute(this).results[0];
    return row === undefined ? null : column === undefined ? row : row[column];
  }
  async raw() { return this.db.execute(this).results.map((r) => Object.values(r)); }
}

export class LocalD1 {
  readonly #sqlite: Sqlite3Static;
  readonly #db: Database;
  constructor(sqlite: Sqlite3Static, db: Database) { this.#sqlite = sqlite; this.#db = db; }

  prepare(sql: string) { return new Statement(this, sql); }

  execute(s: Statement) {
    const results: Row[] = [];
    const before = Number(this.#db.changes(true));
    const stmt = this.#db.prepare(s.sql);
    try {
      if (s.params.length) stmt.bind(s.params as BindingSpec);
      while (stmt.step()) results.push(stmt.get({}) as Row);
    } catch (e) {
      throw new Error(`D1_ERROR: ${(e as Error).message}`);
    } finally {
      stmt.finalize();
    }
    const written = Number(this.#db.changes(true)) - before;
    return {
      success: true as const, results,
      meta: {
        changes: written ? Number(this.#db.changes()) : 0,
        last_row_id: Number(this.#sqlite.capi.sqlite3_last_insert_rowid(this.#db)),
        // SQLite doesn't count rows read the way D1 bills them; the rows returned are a floor.
        rows_read: results.length + written, rows_written: written,
        duration: 0, size_after: 0, changed_db: written > 0,
      },
    };
  }

  /** All or nothing, as D1 runs a batch. */
  async batch(statements: Statement[]) {
    return this.#db.transaction(() => statements.map((s) => this.execute(s)));
  }

  async exec(sql: string) { this.#db.exec(sql); return { count: 0, duration: 0 }; }

  export(): Uint8Array { return this.#sqlite.capi.sqlite3_js_db_export(this.#db); }
}

/** Open a saved database, or a new one with the Worker's own migrations applied. */
export async function openD1(saved: Uint8Array | null, migrations: string[]): Promise<LocalD1> {
  const sqlite = await sqlite3InitModule();
  const db = new sqlite.oo1.DB(":memory:");
  if (saved) {
    const { capi, wasm } = sqlite;
    const at = wasm.allocFromTypedArray(saved);
    const rc = capi.sqlite3_deserialize(db.pointer!, "main", at, saved.byteLength, saved.byteLength, capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE);
    db.checkRc(rc);
  } else {
    for (const sql of migrations) db.exec(sql);
  }
  return new LocalD1(sqlite, db);
}
