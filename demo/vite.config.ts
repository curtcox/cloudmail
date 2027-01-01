import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import preact from "@preact/preset-vite";
import { defineConfig, type Plugin } from "vite";

const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const filesIn = (dir: string, ext: string) => readdirSync(path(dir)).filter((f) => f.endsWith(ext)).sort().map((f) => `${dir}/${f}`);

/** Saved demo state is only reused by the code that made it: same schema, same simulated cloud, same sample data. */
const version = createHash("sha256");
for (const f of [...filesIn("../worker/migrations", ".sql"), ...filesIn("src/cloud", ".ts")]) version.update(readFileSync(path(f)));

/** In the built page only: the dev server's own inline scripts would be refused. */
const policy: Plugin = {
  name: "content-security-policy",
  apply: "build",
  transformIndexHtml: () => [{
    tag: "meta", injectTo: "head-prepend",
    attrs: { "http-equiv": "Content-Security-Policy", content: "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'" },
  }],
};

export default defineConfig({
  plugins: [preact(), policy],
  // Relative, so the build works under any path, such as a project's GitHub Pages site.
  base: "./",
  define: { __DEMO_VERSION__: JSON.stringify(version.digest("hex").slice(0, 16)) },
  resolve: {
    alias: { "cloudflare:workers": path("src/cloud/workers-runtime.ts"), "demo:instance": path("src/cloud/index.ts") },
    dedupe: ["preact", "@preact/signals"],
  },
  // The package finds its .wasm file relative to itself.
  optimizeDeps: { exclude: ["@sqlite.org/sqlite-wasm"] },
  build: { target: "es2022", sourcemap: true, chunkSizeWarningLimit: 1500 },
  test: { include: ["test/**/*.test.ts"], testTimeout: 30_000, hookTimeout: 60_000 },
} as Parameters<typeof defineConfig>[0]);
