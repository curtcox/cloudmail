import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { generateKeyPairSync } from "node:crypto";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  // A throwaway P-256 key standing in for devicebasedauth.org's issuer key (test/dba.ts).
  const dba = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const dbaPublic = { ...dba.publicKey.export({ format: "jwk" }), kid: "dba-test", alg: "ES256", use: "sig" };
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          // Tests run queue work inline (test/inline-queues.ts), so nothing consumes these in the background.
          queueProducers: {
            INBOUND: { queueName: "cloudmail-test-unconsumed" },
            OUTBOUND: { queueName: "cloudmail-test-unconsumed" },
            TASKS: { queueName: "cloudmail-test-unconsumed" },
          },
          bindings: {
            TEST_MIGRATIONS: migrations,
            ENVIRONMENT: "test",
            SUBETHA_TOKEN: "test-subetha-token",
            SUBETHA_WEBHOOK_SECRET: "test-subetha-secret",
            PUBLIC_URL: "https://mail.test",
            DBA_ISSUER: "https://dba.test",
            DBA_JWKS: JSON.stringify({ keys: [dbaPublic] }),
            DBA_STATUS_TTL: "0",
            TEST_DBA_PRIVATE_JWK: JSON.stringify(dba.privateKey.export({ format: "jwk" })),
          },
        },
      }),
    ],
    // The slowest tests take about a second; the rest is room for a CI machine that stalls. One
    // that stood still for four seconds failed a test at Vitest's default of five.
    test: { setupFiles: ["./test/setup.ts"], testTimeout: 15_000 },
  };
});
