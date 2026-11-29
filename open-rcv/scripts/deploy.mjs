// npm run deploy: ship the Worker and bring the D1 database up to date.
// First run on a new account: the database doesn't exist yet, so deploy first
// (wrangler creates the D1 database it names), then migrate, then deploy again.
import { execSync } from "node:child_process";

const run = (cmd) => execSync(cmd, { stdio: "inherit" });
const migrate = () => run("npx wrangler d1 migrations apply DB --remote");

try {
  migrate();
} catch {
  console.log("\nNo database yet. Deploying once so Cloudflare creates it, then migrating.\n");
  run("npx wrangler deploy");
  migrate();
}
run("npx wrangler deploy");
