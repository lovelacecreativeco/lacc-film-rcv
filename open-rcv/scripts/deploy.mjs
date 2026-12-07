// npm run deploy: ship the Worker and bring the D1 database up to date.
// First run on a new account the database doesn't exist yet, so deploy once (wrangler creates
// the D1 database the config names), then migrate, then deploy again. Any other migration
// error stops the deploy, so code never ships ahead of its schema.
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

const run = (cmd) => execSync(cmd, { stdio: "inherit" });
const migrate = () => run("npx wrangler d1 migrations apply DB --remote");

const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const dbName = /"database_name"\s*:\s*"([^"]+)"/.exec(config)?.[1] ?? "open-rcv";
let exists = true;
try {
  const list = JSON.parse(execSync("npx wrangler d1 list --json", { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }));
  exists = list.some((d) => d.name === dbName);
} catch {
  // Couldn't list databases (not logged in, network): let the migration below report the real error.
}

if (!exists) {
  console.log(`\nNo D1 database named "${dbName}" yet. Deploying once so Cloudflare creates it, then migrating.\n`);
  run("npx wrangler deploy");
}
migrate();
run("npx wrangler deploy");
