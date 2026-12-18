import preact from "@preact/preset-vite";
import { defineConfig, type Plugin } from "vite";

// Built into the Worker's static assets; `vite dev` proxies the API to wrangler dev on :8787.
// embed-demo/ is a stand-in host page for the embeddable UI; like a real host, it serves its page for
// every path under its base path.
const embedDemo: Plugin = {
  name: "embed-demo-fallback",
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (req.url && /^\/embed-demo(\/(?!demo\.ts|index\.html)[^.]*)?$/.test(req.url.split("?")[0]!)) req.url = "/embed-demo/index.html";
      next();
    });
  },
};

export default defineConfig({
  plugins: [preact(), embedDemo],
  build: { outDir: "../worker/public", emptyOutDir: true, sourcemap: true },
  server: { proxy: { "/v1": { target: "http://localhost:8787", ws: true }, "/auth": "http://localhost:8787", "/mcp": "http://localhost:8787", "/dev": "http://localhost:8787" } },
});
