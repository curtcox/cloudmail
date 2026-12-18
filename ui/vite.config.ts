import preact from "@preact/preset-vite";
import { defineConfig } from "vite";

// Built into the Worker's static assets; `vite dev` proxies the API to wrangler dev on :8787.
export default defineConfig({
  plugins: [preact()],
  build: { outDir: "../worker/public", emptyOutDir: true, sourcemap: true },
  server: { proxy: { "/v1": { target: "http://localhost:8787", ws: true }, "/auth": "http://localhost:8787", "/mcp": "http://localhost:8787", "/dev": "http://localhost:8787" } },
});
