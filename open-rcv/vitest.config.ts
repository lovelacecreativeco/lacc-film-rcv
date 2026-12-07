import { generateKeyPairSync } from "node:crypto";
import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// A stand-in Cloudflare Access team: the tests sign tokens with this key, and the Worker fetches
// the public half from https://test-team.cloudflareaccess.com/cdn-cgi/access/certs as it would live.
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ACCESS_KID = "test-kid-1";
const publicJwk = { ...publicKey.export({ format: "jwk" }), kid: ACCESS_KID, alg: "RS256", use: "sig" };
const privateJwk = { ...privateKey.export({ format: "jwk" }), kid: ACCESS_KID };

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
            // Your own address and Access settings in wrangler.jsonc never reach the tests.
            PUBLIC_URL: "",
            ACCESS_TEAM_DOMAIN: "test-team.cloudflareaccess.com",
            ACCESS_AUD: "test-aud-tag",
            SUPER_ADMINS: "Dean@School.edu, ops@school.edu",
            TEST_ACCESS_PRIVATE_JWK: JSON.stringify(privateJwk),
            TEST_MIGRATIONS: migrations,
          },
          outboundService: async (req: Request) => {
            if (new URL(req.url).href === "https://test-team.cloudflareaccess.com/cdn-cgi/access/certs") {
              return new Response(JSON.stringify({ keys: [publicJwk] }), { headers: { "content-type": "application/json" } });
            }
            return new Response("no network in tests", { status: 599 });
          },
        },
      };
    }),
  ],
  test: { include: ["test/**/*.test.ts"], setupFiles: ["./test/apply-migrations.ts"] },
});
