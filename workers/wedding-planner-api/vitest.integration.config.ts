import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const database = process.env.WEDDING_INTEGRATION_DATABASE_URL;
if (!database)
  throw new Error("Use the test:integration task with disposable PostgreSQL");

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: {
        hyperdrives: { HYPERDRIVE: database },
        bindings: {
          DEPLOYMENT_ENV: "preview",
          CF_PAGES_HOST: "personal-site.example.test",
          BETTER_AUTH_URL: "https://pr-42.personal-site.example.test",
          BETTER_AUTH_SECRET:
            "integration-secret-that-is-at-least-thirty-two-characters",
        },
      },
    }),
  ],
  test: {
    fileParallelism: false,
    // Sign-up and sign-in exercise real password hashing and database round trips.
    testTimeout: 20_000,
    include: ["tests/integration/**/*.test.ts"],
  },
});
