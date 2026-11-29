# OpenRCV

Ranked choice voting for screenings, showcases, festivals, pitch nights and anything else where a room picks its favorites.
People scan a QR on the projector, rank their top picks on their phone, and you reveal the results from last place to first.

It runs on Cloudflare's free plan: one Worker, its static files and one D1 database. Nothing runs when nobody votes, so a tool you use four times a year costs nothing the rest of the year.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/YOUR-ORG/open-rcv)

> Publishing this repo yourself? Replace `YOUR-ORG/open-rcv` in the button link above with your public GitHub repo. The button only works for public repos on github.com or gitlab.com.

| Default brand | Same app, LACC Cinema & Television brand |
|---|---|
| ![OpenRCV ballot](docs/ballot-open.png) | ![LACC ballot](docs/ballot-lacc.png) |

## What it does

- **Step-by-step ballot.** Pick a favorite, then the next, then review and send. Made for phones, works at 320 px.
- **Open or guarded voting, per poll.**
  - *Open:* scan the QR, one ballot per browser. Good for a class or a meetup.
  - *Guarded:* every voter needs a printed one-time code. Use it when cheating is likely.
- **Code books.** A stack of printable slips (code + QR) for one audience. One slip votes once in each poll that uses the book, so it works for day 1 and day 2.
- **Room checks.** These make voting from outside the room harder:
  - *Scan the screen:* the QR on the projector changes every 20 seconds, so a link pasted into a group chat stops working within a minute. A voter who can't scan gets a single-use **door code** from you.
  - *Room PIN:* a 4-digit number shown on the projector.
- **Ballot review.** Every ballot is listed with its time, code and phone number (`#7 ×3` flags one phone that sent three). A per-minute strip shows bursts. You can void and restore one ballot, a whole minute, everything from one QR, or every ballot without a code.
- **Real instant-runoff counting.**
  - One entry is eliminated per round.
  - Ties are broken by the earlier rounds first, then by a draw that is fixed by the poll, so counting again gives the same result.
  - Every tie-break shows in the round-by-round breakdown.
  - Places 1 to 5 come from re-running the count without the earlier winners.
- **Results when you say so.** Reveal them on a phone page, or on a projector view that shows places from last to first, one key press at a time.
- **Import winners.** Pull the top N from earlier polls into a final round.
- **CSV import and export.** Import entries, export the winners and every ballot.
- **A grace window.** A guarded voter who had the ballot open when you closed the poll still gets 90 seconds to send it.

## Run it on your computer

You need Node 20 or newer. You don't need a Cloudflare account to try it.

```bash
npm install
cp .dev.vars.example .dev.vars      # then set ADMIN_PASSWORD in .dev.vars
npm run demo                        # optional: one open poll with 8 entries
npm run dev
```

Open http://localhost:8787 to vote and http://localhost:8787/admin to run polls. `npm test` runs the test suite.

## Put it online

**Option 1: the button.** Click **Deploy to Cloudflare** above. Cloudflare then:

1. copies the repo into your GitHub account,
2. creates the D1 database,
3. asks for `ADMIN_PASSWORD`,
4. deploys the Worker.

After that, every push to your copy deploys again.

**Option 2: the command line.**

```bash
npx wrangler login
npx wrangler secret put ADMIN_PASSWORD
npm run deploy
```

`npm run deploy` brings the database up to date (`migrations/`), then ships the Worker. The first time, it deploys once so Cloudflare creates the database, then migrates.

Two settings matter once it's live:

- **ADMIN_PASSWORD** (a secret, at least 10 characters). Until it's set, `/admin` shows a page that explains how to set it.
- **PUBLIC_URL** in `wrangler.jsonc`, for example `https://vote.example.edu`. Slips and the projector QR point here. If you leave it blank, they point to the address you opened admin at.

`SECRET_KEY` signs cookies. It's optional: if it isn't set, the app makes one on first run and keeps it in D1.

Want your own domain? In the Cloudflare dashboard open the Worker, then **Settings → Domains & Routes**.

## Make it yours in 5 minutes

Everything that makes a deployment look like yours lives in one folder under `brands/`.

1. Copy `brands/open` to `brands/yourname`.
2. Edit `brands/yourname/brand.json`:
   - **Name and links:** `name`, `org`, `tagline`, `orgUrl`, `orgLinkLabel` (header and footer).
   - **Colors:** `colors`. Pick `scheme: "light"` or `"dark"`.
   - **Fonts:** `fonts.display`, `fonts.body` and `fonts.mono`, plus `fonts.css` for a Google Fonts link. Leave `css` empty to use system fonts.
   - **Headlines:** `display` controls uppercase, weight and letter spacing.
   - **Corners and texture:** `radius` (`"0px"` for square, `"12px"` for round) and `grain` (film-grain texture).
   - **Words:** `words` says what you call things, like `film`/`films` or `song`/`songs`, `student` or `guest`, and the labels for the five optional fields (creator, category, tags, detail 1, detail 2). The ballot, admin pages and CSV headers all use these words.
   - **Category colors:** `categories` gives a category a fixed color (for example, one per class). Others get a stable color automatically.
   - **Copy:** `copy` has a few lines of text, such as "Your ballot is in".
3. Replace `brands/yourname/logo.svg`. It's shown at 38 px, so a simple mark works best. Give the `<svg>` a `role="img"` and an `aria-label`.
4. Optional: put extra CSS in `brands/yourname/theme.css`.
5. Add one line to `brands/index.ts`: `import yourname from "./yourname";`, and add it to the `brands` object.
6. Set `"BRAND": "yourname"` in `wrangler.jsonc`. Run `npm run dev` to check it, then push or `npm run deploy`.

To try a brand without editing anything, run `npx wrangler dev --var BRAND:lacc`.

Two brands ship with the app:

- **`open`:** the neutral default. Ballot-paper colors and system fonts, with nothing to load.
- **`lacc`:** LACC Cinema & Television in the lacccinematv.com look. It doubles as an example of a dark, condensed, uppercase brand with category colors.

## Free plan limits, and what that means

Cloudflare's free plan allows 100,000 Worker requests a day and 10 ms of CPU time per request. D1 allows 5 million rows read and 100,000 rows written a day.

- A voter uses about 5 to 10 requests. A 300-person showcase uses a few thousand.
- Counting 300 ballots across 40 entries, all five places, takes about 1.5 ms (`npm run bench`).
- The voting screen checks for updates every 5 seconds: about 720 requests an hour per projector.
- An admin page left open on a running poll refreshes every 8 seconds. It pauses while the tab is hidden and stops after 30 minutes without activity, so a forgotten tab can't use up the day's database reads.
- At 300 ballots and 40 entries, the public results page is about 12 KB. Each place's round-by-round count loads on its own, and long counts fold their early rounds into one line each.
- Limits reset at midnight UTC. Past a limit, requests fail until the reset.

## What it can't stop

- In **Open** mode, one person can vote again from a private window or a second phone. That isn't flagged, though bursts show in the per-minute strip. Use **Guarded** mode when that matters.
- **Room PIN** can be texted to a friend, and it only slows down remote guessing (a phone is locked out after 10 wrong tries, but a script can use fresh browsers).
- **Scan the screen:** one scanned link works for about a minute after it leaves the screen, and in that minute it can be reused from private windows. The Ballots list counts ballots per QR, and **Void these** removes a batch from one QR.
- One deployment has one organizer password. There are no user accounts.
- Slips are only as secret as the paper they're printed on.

## How it's built

| Part | What |
|---|---|
| Server | [Hono](https://hono.dev) on Cloudflare Workers, pages rendered with hono/jsx |
| Data | Cloudflare D1 (SQLite). Schema in `migrations/` |
| Counting | `src/tally.ts`, pure functions, tested against hand-worked counts |
| Ballot | `public/ballot.js`, no framework |
| QR codes | `public/vendor/qrcode.js` (qrcode-generator, MIT), bundled with the app, so no CDN calls |
| Tests | vitest with the Workers runtime and a local D1 |

Where things are: `src/routes/voter.tsx` (voting), `src/routes/admin.tsx` (organizer), `src/guards.ts` (codes, PIN, scan, rate limits), `src/views/` (pages), `public/` (CSS and browser scripts).

## Splitting this into its own repo

This folder is self-contained. From the repository that holds it:

```bash
git subtree split --prefix open-rcv -b open-rcv-only
```

Push that branch to a new public repo, then update the Deploy button link above.

## License

GPL v2, the same as the app it was ported from. See `LICENSE`.

## Moving over from the Docker version

If you ran the earlier Docker/Flask Film RCV, you can bring its polls, films, code books and ballots along. Ids are kept, so results stay the same:

```bash
# on the Docker host: export the old database as JSON
docker compose exec -T db psql -U rcv -d rcvdb -At -c "$(node scripts/import-flask.mjs --print-query)" > flask.json
# anywhere with this repo: turn it into SQL and load it into the new, empty D1 database
node scripts/import-flask.mjs flask.json > flask.sql
npx wrangler d1 execute DB --remote --file flask.sql
```

Try it with `--local` first. Run it once, on an empty database.
