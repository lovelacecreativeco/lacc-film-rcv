# 🎬 LACC Cinema & TV Ranked Choice Voting System

Ranked Choice Voting for student film screenings at Los Angeles City College — Cinema & Television Department.

Built for two use cases:
- **Best of Semester** showcases — vote on films from the current term
- **Film Festivals** — submissions spanning multiple semesters, with full metadata context per film

Self-hosted, Docker-based. No student login required to vote.

---

## Features

- **Multiple independent polls** — create a named poll for each event, on demand
- **Step-by-step ballot wizard** — students pick their favorite, then their second, then their third... one question at a time. Clean, mobile-first, no confusion
- **One-time ballot codes** — print a slip per student (code + QR). Each code counts once, so private windows, cleared cookies and second phones don't add votes
- **Ballot review** — every ballot listed with time, code and phone number (#7 ×3 flags one phone sending several ballots), a votes-per-minute strip to spot bursts, and **Void / Restore** per ballot
- **Cookie-only mode** (optional, weaker) — one vote per browser, for informal polls
- **Film details on one line** — class (with its color dot), genre, professor and semester under each title; values every film shares are hidden
- **Multi-genre support** — comma-separated in CSV
- **CSV import** — upload your film list in one shot with a downloadable template
- **Random film order per ballot** (default) — so no film wins by sitting first on a phone screen; switch to CSV order per poll if you want it
- **Configurable top-N picks** — set how many picks voters make per poll (default: 5)
- **Full IRV tabulation** — instant-runoff voting with round-by-round breakdown; one film eliminated per round, ties broken by earlier rounds, then a draw fixed by the poll (re-counting gives the same result); every tie-break is shown, and the admin is warned before revealing a place decided by one
- **1st–5th place standings** — sequential IRV: find 1st, remove it, run again for 2nd, and so on
- **Admin-only results** — IRV results only visible to you until you choose to reveal them
- **Public results page** and **projector view** — toggle on when you're ready; the projector view reveals places from last to first, one key press at a time
- **Collapsible round breakdown** on the public results page — clean by default, expandable for transparency

---

## How Voting Works (IRV)

Students submit their ballot once — ranking their top N films in order. That's it, they're done.

When you close the poll, the app runs **Instant-Runoff Voting** automatically:

1. Count everyone's 1st pick
2. Eliminate the film with the fewest votes
3. Ballots that picked the eliminated film transfer to those voters' next choice
4. Repeat until one film has more than 50% of active votes

The winner is the film with the broadest genuine support — not just the most first-place votes. Used by the Academy Awards, Maine, Alaska, NYC, and many others.

---

## Class Color Codes

| Course | Color |
|---|---|
| Cinema 002 — Intro Production & Storytelling | Green |
| Cinema 010 — Intro to Directing | Blue |
| Cinema 012 — Advanced Directing | Purple |
| Cinema 033 — Advanced Production | Amber/Gold |
| Any other class | Neutral fallback |

---

## Stack

| Component | Technology |
|---|---|
| App | Python / Flask + Gunicorn |
| Database | PostgreSQL 16 |
| Container | Docker + Docker Compose |
| Image registry | GitHub Container Registry (GHCR) |
| Font | Public Sans (Google Fonts) |

---

## Deployment via Dockge

**Compose URL:**
```
https://raw.githubusercontent.com/lovelacecreativeco/lacc-film-rcv/main/compose.yaml
```

Paste into Dockge's "Add Stack" field, then set these environment variables:

| Variable | Description | Example |
|---|---|---|
| `SECRET_KEY` | Random secret for Flask sessions | `python3 -c "import secrets; print(secrets.token_hex(32))"` |
| `DB_PASSWORD` | PostgreSQL password | `a-strong-password` |
| `ADMIN_PASSWORD` | Password for `/admin`, 10+ characters | `a-long-admin-password` |
| `TRUSTED_PROXIES` | Proxy hops in front of the app (optional) | `1` (default, Nginx Proxy Manager) |
| `COOKIE_SECURE` | Send cookies over HTTPS only (optional). Leave at `1` behind HTTPS. Over plain http every form fails with "That didn't go through", so set `0` only for http testing | `1` (default) |
| `PUBLIC_URL` | Address printed on ballot slips (optional). Set it if you manage the app by LAN IP | `https://vote.example.edu` |
| `DISPLAY_TZ` | Time zone for admin times (optional) | `America/Los_Angeles` (default) |
| `APP_PORT` | Host port to expose (optional) | `5000` (default) |

The app **refuses to start** if `SECRET_KEY` or `ADMIN_PASSWORD` is missing or a known default.

---

## Manual Docker Compose

```bash
git clone https://github.com/lovelacecreativeco/lacc-film-rcv.git
cd lacc-film-rcv
cp .env.example .env
# Edit .env and fill in SECRET_KEY, DB_PASSWORD, ADMIN_PASSWORD
docker compose up -d
```

App available at `http://localhost:5000`.

---

## Nginx Proxy Manager

Add a proxy host pointing to port `5000` (or your `APP_PORT`) and turn on SSL. The app reads one `X-Forwarded-For` hop (`TRUSTED_PROXIES=1`) for the login and wrong-code limits. If the app is exposed with no proxy, set `TRUSTED_PROXIES=0`.

---

## Admin Workflow

### Setting up a poll

1. Go to `/admin` and log in
2. Click **Create Poll**. Give it a name, set the top-N picks (default 5) and leave **Require a one-time ballot code** ticked
3. Download the CSV template, fill in your film list and upload it
4. Under **Ballot Codes**, generate one code per expected voter plus ~15% spare, then **Print unused slips** (QR + code, 3 per row)
5. Click **Open Poll**

### On voting night

6. Hand **one slip per person** at the door, as they come in. Never leave the stack on a table, and never post the codes in a chat
7. Students scan the QR (or open the URL and type the code) and pick their favorite, then second favorite, etc.
8. Vote in the room, in a short window (for example 5 minutes after the last film), then click **Close Poll**. The page shows how many students have the ballot open; they get 90 seconds after Close to send it
9. Before revealing, check the **Ballots** panel: does the count match the slips handed out and the people in the room? Any burst in the per-minute strip? **Void** what doesn't belong. Voided ballots stay listed and can be restored
10. Results appear on your admin page — winner, 1st–5th place standings, round-by-round breakdown, and any tie-break explained

### Revealing results (e.g. at a screening or festival)

11. Wait for the 90-second late-ballot window to end, then click **Reveal Results to Public** — the public results page goes live (only while the poll is closed; reopening hides it again)
12. On the projector, open **Projector view** (`/poll/<id>/results?show=1`). Press Space to reveal places from last to first. Students can open `/poll/<id>/results` on their phones

To hide the results again, click the same button to toggle off.

---

## If something goes wrong on voting night

| What you see | What to do |
|---|---|
| A student's slip says "already used" but they didn't vote | Check the Ballots panel for that code. If it's someone else's ballot, Void it and hand the student a new slip |
| "Too many wrong codes from this phone" | That phone typed 10 wrong codes in 10 minutes. Hand the student a new slip and let them use another phone, or wait 10 minutes |
| "Too many wrong passwords" at `/admin/login` | That browser typed 5 wrong passwords. Use another browser, or wait 10 minutes. Restarting the stack clears every lockout |
| One phone shows `#7 ×3` in the Ballots panel | One phone sent three ballots. It may be a lent phone; ask, and Void what doesn't belong |
| QR codes on the slip page are missing | The QR library didn't load. Check the internet connection and reload before printing |
| Slips point at an address students can't open | Set `PUBLIC_URL`, generate fresh codes and print those |

---

## CSV Format

Download the template from the admin panel, or match this structure:

```csv
title,student,genre,class,professor,semester
My Short Film,Jane Smith,"Drama, Thriller",Cinema 033,Prof. Garcia,Fall 2025
Another Story,Alex Johnson,Documentary,Cinema 002,Prof. Kim,Fall 2025
The Final Frame,Sam Lee,"Horror, Sci-Fi",Cinema 012,Prof. Patel,Spring 2026
Festival Entry,Casey Brown,Comedy,Cinema 010,Prof. Nguyen,Spring 2024
```

Only `title` is required. All other columns are optional and appear as a short line under each film on the ballot (values shared by every film are hidden). Multiple genres can be comma-separated. Films appear in a random order on each ballot unless you switch the poll to upload order.

---

## Database Migrations

The app adds the columns for ballot codes and voiding by itself on start (`upgrade_schema()` in `app.py`). Polls from before the upgrade keep cookie-only voting until you turn codes on.

For databases older than v3, run these as needed:

```sql
-- Rename director to student (v2 to v3)
ALTER TABLE film RENAME COLUMN director TO student;

-- Add genre column
ALTER TABLE film ADD COLUMN IF NOT EXISTS genre VARCHAR(100) DEFAULT '';

-- Add sort_order column
ALTER TABLE film ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT 0;

-- Add top_n to polls
ALTER TABLE poll ADD COLUMN IF NOT EXISTS top_n INTEGER DEFAULT 5;

-- Add results_visible to polls
ALTER TABLE poll ADD COLUMN IF NOT EXISTS results_visible BOOLEAN DEFAULT FALSE;
```

Run via Dockge's db container terminal:
```bash
psql -U rcv -d rcvdb -c "ALTER TABLE ..."
```

Or from your Docker host:
```bash
docker exec -it rcv-film-db-1 psql -U rcv -d rcvdb -c "ALTER TABLE ..."
```

---

## Local Development

No Postgres needed:

```bash
cd app
pip install -r requirements.txt -r ../requirements-dev.txt
DATABASE_URL=sqlite:///rcv.db SECRET_KEY=local-dev-secret-key-xyz ADMIN_PASSWORD=local-admin-pw \
  COOKIE_SECURE=0 TRUSTED_PROXIES=0 python app.py
```

Tests (also run in CI before every image push):

```bash
python -m pytest -q tests
```

---

## Updating

GitHub Actions automatically rebuilds the Docker image on every push to `main`. To deploy an update:

1. Push changes to `main`. Tests run first; the image is only pushed when they pass
2. In Dockge, click **Pull & Restart** on the stack

Each image is also tagged `sha-<commit>`. To pin a known-good build, set `GHCR_IMAGE` to that tag.

The `pgdata` volume persists across restarts — no data is lost.

---

## Full Reset

To wipe everything and start fresh:

```bash
docker compose down -v   # -v removes the pgdata volume
docker compose up -d
```

To clear just the ballots for a specific poll without losing films, use **Clear All Ballots** in the admin panel danger zone.

---

## URL Reference

| URL | Who | Description |
|---|---|---|
| `/` | Everyone | Lists all open polls, or redirects if only one is open |
| `/poll/<id>` | Everyone | Ballot for a specific poll (asks for a code when codes are on) |
| `/poll/<id>?code=ABC123` | Everyone | Ballot with the code filled in (what the QR on each slip opens) |
| `/poll/<id>/results` | Everyone (when closed and toggled on) | Public results page |
| `/poll/<id>/results?show=1` | Everyone (when closed and toggled on) | Projector view: full screen, reveals places one key press at a time |
| `/admin` | Admin | List of all polls |
| `/admin/polls/<id>` | Admin | Manage a poll, codes, ballots (void/restore), IRV results |
| `/admin/polls/<id>/codes/print` | Admin | Printable ballot slips with QR codes |

---

*Built for LACC Cinema & Television Department — Equipment Room / Instructional Media*
*GitHub: [lovelacecreativeco/lacc-film-rcv](https://github.com/lovelacecreativeco/lacc-film-rcv)*
