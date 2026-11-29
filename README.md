# LACC Cinema & TV Ranked Choice Voting System

Ranked Choice Voting for student film screenings at Los Angeles City College — Cinema & Television Department.

Built for two use cases:
- **Best of Semester** showcases — vote on films from the current term
- **Film Festivals** — submissions spanning multiple semesters, with full metadata context per film

Self-hosted, Docker-based. No student login required to vote.

---

## Features

- **Multiple independent polls** — create a named poll for each event, on demand
- **Step-by-step ballot wizard** — students pick their favorite, then their second, then their third... one question at a time. Clean, mobile-first, no confusion
- **Open or guarded voting, per poll** — *Open*: students scan the QR on the screen, one ballot per phone browser (fine for a class session). *Guarded*: each voter needs a printed one-time code (for the showcase). Switch any time the poll is closed
- **Voting screen** — one click puts a full-screen QR to the ballot on the projector, plus the short link (when there's no scan check) or the room PIN. It has its own signed link, so it keeps working if you log out of admin, and it updates by itself when you open or close the poll. If it loses its connection it hides the QR and says so in red
- **One-time ballot codes** — print a slip per student (code + QR). Each code counts once per poll, so private windows, cleared cookies and second phones don't add votes
- **Code books** — a named stack of slips for one audience (a class, the showcase crowd). Make and print it before any films exist; one slip works across every poll that uses the book (Day 1 and Day 2)
- **Room check: scan the screen** (default for new polls) — the QR on the voting screen changes every 20 seconds. Scanning opens the plain ballot link, so a link pasted into a group chat or a photo of the screen stops working within about a minute. The Ballots list shows how many ballots came from each QR, so a forwarded link stands out and can be voided in one click. A student whose phone can't scan taps **Can't scan?** and types a **door code** you make with **Let one student in**: it works once, for 2 minutes. It does not stop someone in the room scanning again from a private window; Guarded mode does
- **Room PIN** (the other room check) — a 4-digit number on the projector, new each time the poll opens, which makes voting from outside the room harder (anyone in the room can still text it, so press **New PIN** halfway through a long session)
- **Import winners** — pull the top 3 (or N) from each class poll into the final showcase, with student, class and where each placed
- **Ballot review** — every ballot listed with time, code and phone number (#7 ×3 flags one phone sending several ballots), a votes-per-minute strip to spot bursts, and **Void / Restore** per ballot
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
2. Click **Create Poll**. Give it a name, set the top-N picks (default 5) and pick a **Voting mode**:
   - **Open** for a class session: no slips, students scan the QR on the screen. A private window or second phone can still vote again and is **not** flagged; only a burst in the per-minute strip shows it. Leave **Room check** on *Scan the screen* so a link shared in a group chat doesn't work
   - **Guarded** for the showcase, or wherever cheating is likely: each voter needs a printed one-time code
3. Download the CSV template, fill in your film list and upload it
4. Guarded only: under **Voting Mode**, check the code book (a new one is made with the poll, or pick an existing one), generate one code per expected voter plus ~15% spare, then **Print new slips** (QR + code, 3 per row)
5. Click **Show voting screen**, put that tab on the projector and click **Full screen** (or press F11), so the room can't see or photograph the screen's address. It shows "Voting opens soon" with the QR. If someone did photograph the address, click **New screen link** and open the screen again
6. Click **Open Poll**. The screen switches to "Voting is open" (and shows the PIN) within a few seconds

### On voting night

7. Guarded polls only: hand **one slip per person** at the door, as they come in. Never leave the stack on a table, and never post the codes in a chat
8. Students scan the QR on the screen (Guarded: their slip first, then the screen) and pick their favorite, then second favorite, etc. With **Scan the screen**, the short link alone doesn't vote; a student who can't scan taps **Can't scan?**; click **Let one student in** and show them the code, which works once
9. Vote in the room, in a short window (for example 5 minutes after the last film), then click **Close Poll**. The page shows how many students have the ballot open; they get 90 seconds after Close to send it
10. Before revealing, check the **Ballots** panel: does the count match the slips handed out and the people in the room? Any burst in the per-minute strip? **Void** what doesn't belong. Voided ballots stay listed and can be restored
11. Results appear on your admin page — winner, 1st–5th place standings, round-by-round breakdown, and any tie-break explained

### Revealing results (e.g. at a screening or festival)

12. Wait for the 90-second late-ballot window to end, then click **Reveal Results to Public** — the public results page goes live (only while the poll is closed; reopening hides it again)
13. On the projector, open **Projector view** (`/poll/<id>/results?show=1`). Press Space to reveal places from last to first. Students can open `/poll/<id>/results` on their phones

To hide the results again, click the same button to toggle off.

---

## Class rounds and multi-day showcases

**Each class picks its own best films**
1. Create a poll per class (`Cinema 002 Best of Semester`). For a normal class session pick **Open** with **Scan the screen**: no slips to print. If a class vote matters more, pick **Guarded** and give it its own code book (**Admin → Code books**, e.g. `Cinema 002 (Prof. Kim)`), which you can print before any films exist.
2. Add films when they're ready.
3. Run each class vote, then close it.

**Showcase over two days**
1. Make one book, e.g. `Fall 2026 Showcase audience`, and print its slips.
2. Create `Showcase Day 1` and `Showcase Day 2` polls, both **Guarded**, both using that book, with **Room check: Scan the screen** (or **Room PIN** if many guests have no phone camera).
3. Hand out the slips at the door on either day. One slip votes once on Day 1 and once on Day 2. Someone who only comes on Day 1 simply doesn't vote on Day 2.
4. Before you open a poll, click **Show voting screen** and put it on the projector. Students scan their slip, then the screen (or type the PIN). The screen QR and the PIN are new each time a poll opens, so a slip from yesterday is harder to use from home today.

**Final showcase**
1. Create the final poll, then use **Import winners from other polls**: tick the class polls and choose top 3. Each film shows where it placed (`1st place, Cinema 002 Best of Semester`). Running it again after you void ballots updates each film's place, adds films that moved into the top 3 and lists films that dropped out, so you can remove them.
2. If a place was decided by a tie-break, the import says so. Check that result before the showcase.

---

## If something goes wrong on voting night

| What you see | What to do |
|---|---|
| A student's slip says "already used" but they didn't vote | Check the Ballots panel for that code. If it's someone else's ballot, Void it and hand the student a new slip |
| "Too many wrong codes from this phone" | That phone (or someone on the same WiFi with a script) typed many wrong codes. A valid code or the right PIN always works anyway, so check the slip first. Click **Clear lockouts** on the poll page to reset |
| "Too many wrong passwords" at `/admin/login` | Someone on this network typed many wrong passwords. A laptop that has logged in to admin before can always log in, so use that one, or wait 10 minutes. Restarting the stack clears every lockout |
| One phone shows `#7 ×3` in the Ballots panel | One phone sent three ballots. It may be a lent phone; ask, and Void what doesn't belong |
| QR codes on the slip page are missing | The QR library didn't load. Check the internet connection and reload before printing |
| Slips point at an address students can't open | Set `PUBLIC_URL`, generate fresh codes and print those |
| A student says "That QR code has expired" | Their phone was slow or they scanned a photo. Have them scan the screen again |
| A student's phone can't scan (no camera, or the QR opens inside Instagram or Snapchat) | Have them tap **Can't scan?**, click **Let one student in** on the Room Check card and show them the code. It works once, for 2 minutes. Never put it on the projector |
| One QR in the Ballots list has far more ballots than people who scanned then | Someone forwarded that QR's link. Click **Void these** next to it, then restore any honest ballots one by one |
| The voting screen says "lost its connection" | The projector laptop lost WiFi. Reload the page once it's back |
| A student says the room PIN doesn't work | Check the PIN on the admin page or projector; if you clicked **New PIN**, they need the new one |
| A slip opens "Voting isn't open right now" | No poll using that slip's code book is open. Open the right poll, or check the poll uses the right book |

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
| `/v/ABC123` | Everyone | What the QR on each slip opens: goes to whichever poll using that slip's book is open |
| `/v` | Everyone | Type a code by hand |
| `/poll/<id>?code=ABC123` | Everyone | Ballot with the code filled in |
| `/poll/<id>/results` | Everyone (when closed and toggled on) | Public results page |
| `/poll/<id>/results?show=1` | Everyone (when closed and toggled on) | Projector view: full screen, reveals places one key press at a time |
| `/admin` | Admin | List of all polls |
| `/admin/polls/<id>` | Admin | Manage a poll, codes, ballots (void/restore), IRV results |
| `/admin/books` | Admin | Code books: make, print and manage slips |
| `/admin/books/<id>/print` | Admin | Printable ballot slips with QR codes |
| `/in/<id>/<token>` | Public | The changing link inside the voting-screen QR; marks the phone as in the room, then redirects to the ballot |
| `/admin/polls/<id>/show` | Admin | Voting screen for the projector: QR to the ballot, short link, room PIN |

---

*Built for LACC Cinema & Television Department — Equipment Room / Instructional Media*
*GitHub: [lovelacecreativeco/lacc-film-rcv](https://github.com/lovelacecreativeco/lacc-film-rcv)*
