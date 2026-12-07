# OpenRCV

Ranked choice voting for screenings, showcases, festivals, pitch nights and anything else where a room picks its favorites.
People scan a QR on the projector, rank their top picks on their phone, and you reveal the results from last place to first.

It runs on Cloudflare's free plan: one Worker, its static files and one D1 database. Nothing runs when nobody votes, so a tool you use four times a year costs nothing the rest of the year.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/lovelacecreativeco/open-rcv)

> Publishing your own copy for others? Replace `lovelacecreativeco/open-rcv` in the button link above with your public repo. The button only works for public repos on github.com or gitlab.com.

| Default brand, on a phone | Same app, LACC Cinema & Television brand |
|---|---|
| ![OpenRCV ballot](docs/ballot-open.png) | ![LACC ballot](docs/ballot-lacc.png) |

The projector: the QR voters scan, and the reveal from last place to first.

![Voting screen on the projector](docs/screen-lacc.png)
![Results reveal on the projector](docs/reveal-lacc.png)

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
- **A sign-in for each organizer (optional).** With Cloudflare Access, each teacher or organizer signs in with their own school account and sees only their own polls and code books. Super admins see everything. See [Sign-in for each organizer](#sign-in-for-each-organizer).

## Set it up

You need a free Cloudflare account to put it online. You don't need one to try it on your own computer.

### Try it on your computer first

You need [Node](https://nodejs.org) 20 or newer.

```bash
git clone https://github.com/lovelacecreativeco/open-rcv.git
cd open-rcv
npm install
cp .dev.vars.example .dev.vars      # then open .dev.vars and set ADMIN_PASSWORD (10+ characters)
npm run demo                        # optional: one open poll with 8 entries
npm run dev
```

Open http://localhost:8787 to vote and http://localhost:8787/admin to run polls. `npm test` runs the tests.

### Put it online: the button (no terminal)

1. Click **Deploy to Cloudflare** at the top of this page and sign in to Cloudflare.
2. Cloudflare asks where to put your copy of the code. Pick your GitHub account and a name.
3. It asks for `ADMIN_PASSWORD`. Pick one of 10 characters or more. This is the organizer login.
4. Click **Deploy**. Cloudflare copies the repo, creates the D1 database, builds and deploys. It takes a minute or two.
5. Open the address it gives you (`https://open-rcv.<your-account>.workers.dev`), go to `/admin` and log in.
6. Open **Branding** in admin to add your name, logo and colors (see [Change the look](#change-the-look)).

From then on, every push to your copy deploys again.

### Put it online: the command line

```bash
npx wrangler login                     # opens a browser to sign in to Cloudflare
npx wrangler secret put ADMIN_PASSWORD # type the organizer password
npm run deploy
```

`npm run deploy` creates the D1 database the first time, brings it up to date (`migrations/`), then ships the Worker. Run it again after any change.

### Settings after it's live

| Setting | Where | What it does |
|---|---|---|
| `ADMIN_PASSWORD` | secret (dashboard: Worker → **Settings → Variables and Secrets**) | The organizer login. Until it's set, `/admin` explains how to set it. |
| `PUBLIC_URL` | `wrangler.jsonc` vars | The address slips and the projector QR point to, for example `https://vote.example.edu`. Blank means the address you opened admin at. |
| Time zone | admin **Branding** page, or `timeZone` in `brand.json` | Times on receipts and admin pages. |
| `OPEN_NETWORK_LIMIT` | `wrangler.jsonc` vars | Optional cap on ballots per network per minute in Open mode. Off (`"0"`) by default. See [What it can't stop](#what-it-cant-stop). |
| `SECRET_KEY` | secret, optional | Signs cookies. When it isn't set, the app makes one on first run and keeps it in D1. |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | `wrangler.jsonc` vars, optional | Turn on a sign-in for each organizer through Cloudflare Access. See [Sign-in for each organizer](#sign-in-for-each-organizer). |
| `SUPER_ADMINS` | `wrangler.jsonc` vars, optional | Emails, separated by commas, that see every poll, can give a poll to someone else, and can change Branding. |

Want your own domain? In the Cloudflare dashboard open the Worker, then **Settings → Domains & Routes**, then set `PUBLIC_URL` to match.

## Sign-in for each organizer

By default there is one admin password, and everyone who knows it sees every poll. If several people run polls (for example, each professor runs votes in their own class), put **Cloudflare Access** in front of `/admin`. Access is part of Cloudflare Zero Trust, which is free for up to 50 users.

When Access is on:

- Each person signs in with their own account: a school Google or Microsoft account, or a one-time code sent to their email. Cloudflare runs the sign-in, so the app stores no passwords and needs no password resets.
- Each person sees and runs only the polls and code books they made. Another person's poll shows "Page not found", even if someone types its address.
- Emails in `SUPER_ADMINS` see every poll, can give a poll to someone else, and are the only ones who can change **Branding**.
- Voters don't sign in. Access covers `/admin` only, so ballots, the voting screen and results work as before.
- The admin password still works if it's set, and it can see everything. Use it as a backup way in. To turn it off, delete the `ADMIN_PASSWORD` secret.

### Turn it on

You need the site on your own domain (for example `vote.example.edu`, see [Settings after it's live](#settings-after-its-live)). Don't turn on Access for the whole `workers.dev` address: that would make voters sign in too.

1. **Open Zero Trust.** In the Cloudflare dashboard open **Zero Trust**. The first time, pick a team name and the Free plan. Your team domain is `<team-name>.cloudflareaccess.com`. You can find it later under **Settings → Custom Pages**.
2. **Choose how people sign in.** Under **Settings → Authentication → Login methods**, **One-time PIN** (a code by email) is on already. To use school accounts, add **Google Workspace** or **Microsoft Entra ID** there.
3. **Add the application.** Go to **Access → Applications → Add an application → Self-hosted**.
   - Name: for example `Voting admin`.
   - Domain: your voting domain, with the path `admin`. Add a second path `admin/*`.
   - Session duration: for example 24 hours.
4. **Say who may sign in.** Add a policy with action **Allow**. Under **Include**, choose one:
   - **Emails**: paste the organizers' addresses, one per line.
   - **Emails ending in**: for example `@example.edu` lets anyone at the school in.
   - An **Access list** (**My Team → Lists**): keep the organizer list there, and update it without touching the application.
5. **Copy the audience tag.** Open the application's **Overview** (or **Basic information**) and copy the **Application Audience (AUD) Tag**.
6. **Tell the app.** In `wrangler.jsonc`, under `vars`:
   ```jsonc
   "ACCESS_TEAM_DOMAIN": "your-team.cloudflareaccess.com",
   "ACCESS_AUD": "the-long-aud-tag-you-copied",
   "SUPER_ADMINS": "you@example.edu, dean@example.edu"
   ```
   Then run `npm run deploy`. Set these in `wrangler.jsonc`, not in the dashboard: a deploy replaces variables set in the dashboard with the ones in the file.
7. **Check it.** Open `/admin` in a private window. Cloudflare should ask you to sign in, then show your email next to **Sign out**.

### Polls made before sign-in

Polls and code books made with the admin password have no owner. Only super admins see them. To give one to a professor, a super admin opens the poll, goes to **Edit poll details → Owner**, types the professor's email and clicks **Change owner**. Leave **Give them its code book too** ticked if no other poll uses that code book. A code book's own page has an owner field as well.

### How it stays safe

Every admin request is checked by the Worker, not just by Cloudflare's sign-in page. Cloudflare Access sends a signed token with each request. The app checks its signature against your team's public keys, plus its audience tag, issuer and expiry. Without a valid token, `/admin` falls back to the password login. So a missing Access policy, or the site's `workers.dev` address, never lets someone in as a professor. The public keys are fetched from your team domain about once an hour. That is the only call the Worker makes to another server.

Removing someone takes effect when their Access session ends. To end it at once, revoke it under **Zero Trust → Access → Applications → your application**, or in their user record under **My Team → Users**.

## Change the look

There are two ways. Most people only need the first.

### From admin, no code

Log in and open **Admin → Branding**. With [sign-in for each organizer](#sign-in-for-each-organizer) on, only super admins see this page. You can change:

- **Logo:** upload an SVG, PNG, JPG or WebP (up to 256 KB). It shows in the header, on the projector, on printed slips and as the tab icon.
- **Names and links:** the name in the header, the line under it, a tagline, the footer link, the time zone.
- **Colors:** dark or light background, card and button corners, and all 15 colors, with a live preview as you pick. The page warns when a text color is hard to read on its background.
- **Type:** headline and body fonts, a Google Fonts stylesheet link, all-caps headlines, film grain.
- **Words:** what you call things ("film" or "song", "student" or "guest") and the labels of the five optional fields. The CSV template follows them.
- **Copy:** the line above the poll title, the thank-you headline and the footer text.

Changes show for everyone as soon as you save. There's nothing to redeploy. They are stored in your D1 database, so they survive updates and redeploys. **Reset to the folder brand** at the bottom of the page undoes all of them.

Under the hood, the Branding page only stores what you changed. Everything else comes from the brand folder below.

### From a brand folder, in code

Use a brand folder when you want your look kept in git, want CSS the Branding page doesn't offer, or run several deployments with different looks.

1. Copy `brands/open` to `brands/yourname`.
2. Edit `brands/yourname/brand.json`. **[brands/README.md](brands/README.md) explains every key and exactly what each color paints.**
3. Replace `brands/yourname/logo.svg` with your mark.
4. Optional: add CSS to `brands/yourname/theme.css`. It loads after the shared styles.
5. Set `"BRAND": "yourname"` in `wrangler.jsonc`, check it with `npm run dev`, then push or run `npm run deploy`.

New folders are picked up on their own. On your own computer, add `?brand=yourname` to any page to compare brands without changing anything.

A brand folder can also do a few things the Branding page can't: fixed colors per category, sample rows for the CSV template, the mono font, and headline weight and letter spacing.

If you use both, the Branding page wins for any setting you changed there.

### Brands that ship

- **`open`:** the neutral default. Ballot-paper colors and system fonts, with nothing to load.
- **`lacc`:** LACC Cinema & Television in the lacccinematv.com look. Set `"BRAND": "lacc"` to use it. It doubles as an example of a dark, condensed, uppercase brand with category colors.

## Keep your copy up to date

The Deploy button makes a copy of this repo, not a fork. To pull in later fixes:

```bash
git remote add upstream https://github.com/lovelacecreativeco/open-rcv.git   # once
git pull upstream main
git push                                                                     # deploys
```

Branding done on the admin page lives in your database, not in the code, so it never conflicts with an update. A brand folder of your own is a new folder, so it doesn't conflict either.

## Free plan limits, and what that means

Cloudflare's free plan allows 100,000 Worker requests a day and 10 ms of CPU time per request. D1 allows 5 million rows read and 100,000 rows written a day.

- A voter uses about 5 Worker requests to vote (static files like CSS and the ballot script are free and don't count). The thank-you page then checks for results every 45 seconds, for up to 20 minutes: about 25 more. A 300-person showcase uses around 10,000 requests in all.
- Counting 300 ballots across 40 entries, all five places, takes about 1.5 ms (`npm run bench`).
- The voting screen checks for updates every 5 seconds while voting is open (about 720 requests an hour), every 20 seconds otherwise, and stops once results are published.
- An admin page left open on a running poll refreshes every 8 seconds. It pauses while the tab is hidden and stops after 30 minutes without activity, so a forgotten tab can't use up the day's database reads.
- At 300 ballots and 40 entries, the public results page is about 12 KB. Each place's round-by-round count loads on its own, and long counts fold their early rounds into one line each.
- Limits reset at midnight UTC. Past a limit, requests fail until the reset.

## What it can't stop

- In **Open** mode, one person can vote again from a private window or a second phone, and a script can send many ballots. That isn't flagged, though bursts show in the per-minute strip. For a poll on the open internet you can cap ballots per network per minute with `OPEN_NETWORK_LIMIT` in `wrangler.jsonc` (for example `"120"`). It's off by default, because a whole room on one WiFi counts as one network. A refused voter keeps their picks and is asked to send again, and admin shows how many were turned away. A script that switches networks gets past it. Use **Guarded** mode when the result matters.
- **Room PIN** can be texted to a friend, and it only slows down remote guessing (a phone is locked out after 10 wrong tries, but a script can use fresh browsers).
- **Scan the screen:** one scanned link works for about a minute after it leaves the screen, and in that minute it can be reused from private windows. The Ballots list counts ballots per QR, and **Void these** removes a batch from one QR.
- Without Cloudflare Access, one deployment has one organizer password, and everyone with it sees every poll. Turn on [Sign-in for each organizer](#sign-in-for-each-organizer) to give each person their own polls.
- A professor's polls are private from other professors in admin, but a poll's ballot and public results pages are open to anyone with the link, as before.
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

Where things are: `src/routes/voter.tsx` (voting), `src/routes/admin.tsx` (organizer), `src/brand.ts` and `src/brand-ui.ts` (brand folders and the Branding page), `src/guards.ts` (codes, PIN, scan, rate limits), `src/access.ts` (Cloudflare Access sign-in), `src/views/` (pages), `public/` (CSS and browser scripts).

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
