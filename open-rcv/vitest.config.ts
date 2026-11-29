import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => {
      const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));
      return {
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            // The tests describe the default brand, so a fork that switches BRAND keeps them green.
            BRAND: "open",
            // The cap is off by default (wrangler.jsonc); tests switch it on to check it works.
            OPEN_NETWORK_LIMIT: "120",
            ADMIN_PASSWORD: "correct-horse-battery",
            SECRET_KEY: "test-secret-key-0123456789abcdef",
            TEST_MIGRATIONS: migrations,
          },
        },
      };
    }),
  ],
  test: { include: ["test/**/*.test.ts"], setupFiles: ["./test/apply-migrations.ts"] },
});
