// Exhaustiveness and AGENTS.md convention lint (TASKS.md ^lint-check).
// Runs directly on workspace TypeScript sources via typescript-eslint's projectService (no build step).
import tseslint from "typescript-eslint";

const bareFetchSelectors = [
  {
    selector: "CallExpression[callee.name='fetch']",
    message: "AGENTS.md (Outbound HTTP / UI transport): do not call bare fetch; use providerFetch (worker) or send() in ui/src/transport.ts.",
  },
  {
    selector: "CallExpression[callee.object.name='globalThis'][callee.property.name='fetch']",
    message: "AGENTS.md (Outbound HTTP / UI transport): do not call globalThis.fetch; use providerFetch (worker) or send() in ui/src/transport.ts.",
  },
];

const envComparisonSelectors = [
  {
    selector: "BinaryExpression[left.property.name='ENVIRONMENT']",
    message: "Use isLocal(env), isTest(env), or isProduction(env) from worker/src/env.ts instead of comparing ENVIRONMENT directly.",
  },
  {
    selector: "BinaryExpression[right.property.name='ENVIRONMENT']",
    message: "Use isLocal(env), isTest(env), or isProduction(env) from worker/src/env.ts instead of comparing ENVIRONMENT directly.",
  },
  {
    selector: "CallExpression[callee.property.name='includes'] > MemberExpression[property.name='ENVIRONMENT']",
    message: "Use isLocal(env), isTest(env), or isProduction(env) from worker/src/env.ts instead of checking ENVIRONMENT directly.",
  },
];

const workerRequestMeterSelector = {
  selector: "CallExpression[callee.property.name='add'][arguments.0.value='workers.requests']",
  message: "Use withSvc() or meterWorkerInvocation() in worker/src/db.ts instead of metering workers.requests directly.",
};

const uiTransportBypassSelectors = [
  {
    selector: "NewExpression[callee.name='EventSource']",
    message: "AGENTS.md (The UI calls operations only): use followEvents() from ui/src/api.ts instead of EventSource.",
  },
  {
    selector: "JSXOpeningElement[name.name='a'] JSXAttribute[name.name='href'] Literal[value=/\\/v1\\//]",
    message: "AGENTS.md (The UI calls operations only): never link directly to /v1/ in JSX; use FileLink or JsonLink via ui/src/transport.ts.",
  },
  {
    selector: "JSXOpeningElement[name.name='a'] JSXAttribute[name.name='href'] TemplateElement[value.raw=/\\/v1\\//]",
    message: "AGENTS.md (The UI calls operations only): never link directly to /v1/ in JSX; use FileLink or JsonLink via ui/src/transport.ts.",
  },
  {
    selector: "JSXOpeningElement[name.name='img'] JSXAttribute[name.name='src'] Literal[value=/\\/v1\\//]",
    message: "AGENTS.md (The UI calls operations only): never load /v1/ images directly in JSX; go through ui/src/transport.ts.",
  },
  {
    selector: "JSXOpeningElement[name.name='img'] JSXAttribute[name.name='src'] TemplateElement[value.raw=/\\/v1\\//]",
    message: "AGENTS.md (The UI calls operations only): never load /v1/ images directly in JSX; go through ui/src/transport.ts.",
  },
];

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/dist-embed/**",
      "worker/public/**",
      "worker/src/vendor/**",
      "build/**",
    ],
  },
  {
    files: ["spec/src/**/*.ts", "worker/src/**/*.ts", "ui/src/**/*.{ts,tsx}", "cli/src/**/*.ts", "demo/src/**/*.{ts,tsx}", "scripts/**/*.ts", "spec/scripts/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: false, requireDefaultForNonUnion: false },
      ],
    },
  },
  {
    files: ["worker/src/**/*.ts"],
    ignores: ["worker/src/providers/http.ts", "worker/src/env.ts", "worker/src/db.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...bareFetchSelectors, ...envComparisonSelectors, workerRequestMeterSelector],
    },
  },
  {
    files: ["worker/src/providers/http.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...envComparisonSelectors, workerRequestMeterSelector],
    },
  },
  {
    files: ["worker/src/env.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...bareFetchSelectors, workerRequestMeterSelector],
    },
  },
  {
    files: ["worker/src/db.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...bareFetchSelectors, ...envComparisonSelectors],
    },
  },
  {
    files: ["ui/src/**/*.{ts,tsx}"],
    ignores: ["ui/src/transport.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...bareFetchSelectors, ...uiTransportBypassSelectors],
    },
  },
);
