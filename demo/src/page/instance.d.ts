/// <reference types="vite/client" />
// The simulated cloud is typed for Workers, which clash with the browser's types, so the page knows
// it only by its contract (vite.config.ts points this name at src/cloud/index.ts).
declare module "demo:instance" {
  export const startInstance: import("../contract.ts").StartInstance;
}
