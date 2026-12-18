import preact from "@preact/preset-vite";
import { defineConfig } from "vite";

// The embeddable UI as one self-contained ES module (styles inlined) for a gateway's page to host:
// `import { mount } from "./cloudmail-ui.js"`. See docs/self-hosting.md, "Embedding the UI".
export default defineConfig({
  plugins: [preact()],
  publicDir: false,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "dist-embed",
    emptyOutDir: true,
    sourcemap: true,
    lib: { entry: "src/embed.tsx", formats: ["es"], fileName: () => "cloudmail-ui.js" },
  },
});
