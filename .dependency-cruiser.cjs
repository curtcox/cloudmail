/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "spec-no-upstream",
      comment: "AGENTS.md (Map): @cloudmail/spec is the standalone contract package and must not import from worker, ui, or cli.",
      severity: "error",
      from: { path: "^spec/src" },
      to: { path: "^(worker|ui|cli)/" },
    },
    {
      name: "ui-no-worker-or-cli",
      comment: "AGENTS.md (The UI calls operations only): ui/src must talk to the Worker only through @cloudmail/spec and ui/src/transport.ts, never import worker or cli.",
      severity: "error",
      from: { path: "^ui/src" },
      to: { path: "^(worker|cli)/" },
    },
    {
      name: "cli-no-worker-or-ui",
      comment: "AGENTS.md (Map): cli/src is generated from @cloudmail/spec and must not import worker or ui.",
      severity: "error",
      from: { path: "^cli/src" },
      to: { path: "^(worker|ui)/" },
    },
    {
      name: "worker-no-ui-or-cli",
      comment: "AGENTS.md (Map): worker/src must not import ui or cli.",
      severity: "error",
      from: { path: "^worker/src" },
      to: { path: "^(ui|cli)/" },
    },
    {
      name: "vendor-isolated",
      comment: "AGENTS.md (Vendored code): worker/src/vendor/devicebasedauth is unmodified upstream code and must not import application modules.",
      severity: "error",
      from: { path: "^worker/src/vendor" },
      to: { pathNot: "^worker/src/vendor" },
    },
    {
      name: "no-circular",
      comment: "AGENTS.md (No import cycles): move what both modules need into a third one; a type-only or dynamic import still counts.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    combinedDependencies: true,
    tsConfig: { fileName: "tsconfig.base.json" },
  },
};
