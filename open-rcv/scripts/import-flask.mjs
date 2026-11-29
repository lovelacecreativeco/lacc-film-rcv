// Move polls, films, code books and ballots from the Docker/Flask app into D1.
//
// 1. On the Docker host, export the old database to JSON (one line):
//      docker compose exec -T db psql -U rcv -d rcvdb -At -c "$(node scripts/import-flask.mjs --print-query)" > flask.json
// 2. Turn it into SQL:      node scripts/import-flask.mjs flask.json > flask.sql
// 3. Load it into a new, empty D1 database:
//      npx wrangler d1 execute DB --remote --file flask.sql      (or --local to try it first)
//
// Run it once, on an empty database: ids are kept, so a second run would clash.
import { readFileSync } from "node:fs";
import { flaskToD1, PSQL_EXPORT } from "./flask-to-d1.mjs";

const arg = process.argv[2];
if (arg === "--print-query") { console.log(PSQL_EXPORT); process.exit(0); }
if (!arg) { console.error("Usage: node scripts/import-flask.mjs flask.json > flask.sql   (or --print-query)"); process.exit(1); }
process.stdout.write(flaskToD1(JSON.parse(readFileSync(arg, "utf8"))));
