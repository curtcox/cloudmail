// Links to files cloudmail serves (attachments, raw messages, exports). Standalone they are plain
// links the session cookie authorizes; otherwise (embedded) they fetch through the transport and save a blob.
import type { ComponentChildren } from "preact";
import { useMemo } from "preact/hooks";
import { toast } from "./state.ts";
import { config, download } from "./transport.ts";

export function FileLink({ path, filename, class: cls, title, children }: { path: string; filename: string; class?: string; title?: string; children: ComponentChildren }) {
  if (config.direct) return <a class={cls} href={path} download={filename} title={title}>{children}</a>;
  const save = (e: Event) => {
    e.preventDefault();
    download(path, filename).catch((err: unknown) => toast(err instanceof Error ? err.message : String(err), "error"));
  };
  return <a class={cls} href={path} onClick={save} title={title}>{children}</a>;
}

/** A JSON document the UI already has, opened in a new tab without a request. */
export function JsonLink({ value, path, children }: { value: unknown; path: string; children: ComponentChildren }) {
  const url = useMemo(() => (!config.direct ? URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" })) : path), [value, path]);
  return <a href={url} target="_blank" rel="noreferrer">{children}</a>;
}
