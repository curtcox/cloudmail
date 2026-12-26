// What a view shows comes through here, so every one of them says when it couldn't be loaded.
import type { OperationInputs, OperationName, ResultOf } from "@cloudmail/spec";
import { useEffect, useRef, useState } from "preact/hooks";
import { call } from "./api.ts";
import { listVersion } from "./state.ts";

export interface Load<T> {
  /** The load failed, and there is nothing to show for the current key. */
  failed: boolean;
  /** Load again; resolves when that ended, and never rejects. */
  reload: () => Promise<void>;
  /** Change what was loaded, such as to add a page to it. */
  set: (value: T) => void;
}

/**
 * Load a value, and again when `key` or `version` changes. `key` says what is loaded and `version`
 * how fresh it must be: when a refresh of the same key fails, what was there stays. An answer that
 * arrives after a newer load started is dropped.
 */
export function useLoad<T>(load: () => Promise<T>, key: unknown, version?: unknown): [T | null, Load<T>] {
  const [value, setValue] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const id = JSON.stringify(key);
  const latest = useRef({ load, id });
  latest.current = { load, id };
  const loaded = useRef<string | null>(null);
  const seq = useRef(0);
  const reload = async () => {
    const mine = ++seq.current;
    const want = latest.current;
    setFailed(false);
    try {
      const v = await want.load();
      if (mine !== seq.current) return;
      loaded.current = want.id;
      setValue(() => v);
    } catch {
      if (mine !== seq.current || loaded.current === want.id) return;
      loaded.current = null;
      setValue(null);
      setFailed(true);
    }
  };
  useEffect(() => {
    void reload();
    return () => { seq.current++; };
  }, [id, version]);
  return [value, { failed, reload, set: (v) => setValue(() => v) }];
}

/** Load an operation's result, and again when its input or the mailbox's contents change. */
export function useOp<N extends OperationName>(name: N, input: OperationInputs[N]): [ResultOf<N> | null, Load<ResultOf<N>>] {
  return useLoad<ResultOf<N>>(() => call(name, input), [name, input], listVersion.value);
}

/** Shown in place of a view until everything it waits for is there. */
export function Loading({ of }: { of: Pick<Load<never>, "failed" | "reload">[] }) {
  const failed = of.filter((l) => l.failed);
  if (!failed.length) return <div class="loading">Loading…</div>;
  return <p class="empty" role="alert">This couldn't be loaded. <button class="link" onClick={() => { for (const l of failed) void l.reload(); }}>Try again</button></p>;
}
