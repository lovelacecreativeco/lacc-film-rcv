import { raw } from "hono/html";
import { categoryStyle } from "../brand";
import { csrfToken, type C, type Who } from "../ctx";
import { GRACE_SECONDS, localTime, ordinal, type Book, type Code, type Entry, type Poll, type ShownPlacement } from "../db";
import type { BallotRow, BookSummary, ImportSource, PollSummary } from "../routes/admin";
import { page } from "./layout";
import { RoundsBreakdown } from "./results";
import { article } from "../brand";
import { BUTTON_RADII, COLOR_FIELDS, COPY_FIELDS, contrastWarnings, LOGO_MAX_BYTES, RADII, TEXT_FIELDS, WORD_FIELDS, type BrandOverrides } from "../brand-ui";

const Csrf = ({ c }: { c: C }) => <input type="hidden" name="csrf_token" value={csrfToken(c)} />;
const s = (n: number, word: string, plural = word + "s") => `${n} ${n === 1 ? word : plural}`;
const cap = (w: string) => w[0].toUpperCase() + w.slice(1);

function adminPage(c: C, title: string, body: unknown, opts: { live?: boolean; status?: number } = {}) {
  return page(c, {
    title: `${title} · ${c.get("brand").config.name} admin`,
    head: <><link rel="stylesheet" href="/admin.css" /><link rel="stylesheet" href="/results.css" /></>,
    scripts: <script src="/admin.js" defer></script>,
    bodyClass: opts.live ? "admin live" : "admin",
  }, (
    <>
      {opts.live ? raw('<script>document.body.dataset.live="1"</script>') : null}
      {body}
    </>
  ), opts.status ?? 200);
}

function Nav({ c, crumbs, children }: { c: C; crumbs: [string, string][]; children?: unknown }) {
  const back = crumbs.length > 1 ? crumbs[crumbs.length - 2] : null;
  const here = crumbs[crumbs.length - 1][1];
  return (
    <nav class="admin-nav">
      <div class="nav-title">
        {back ? <a class="nav-back" href={back[0]}>← {back[1].replace(/^← /, "")}</a> : null}
        {here}
      </div>
      <div class="nav-actions">
        {children}
        <WhoBadge who={c.get("who") ?? null} />
        <form method="post" action="/admin/logout" style="display:inline;"><Csrf c={c} /><button class="btn btn-ghost btn-sm">{c.get("who")?.via === "access" ? "Sign out" : "Log out"}</button></form>
      </div>
    </nav>
  );
}

function WhoBadge({ who }: { who: Who | null }) {
  if (!who) return null;
  const label = who.email ?? "Admin password";
  return <span class="muted small who" title={who.superAdmin ? "Super admin: sees every poll" : "Sees your own polls"}>{label}{who.superAdmin ? " · super admin" : ""}</span>;
}

/** "Prof. Ana Garcia" style label for an owner email, for super admins' lists. */
export const ownerLabel = (owner: string | null) => owner ?? "No owner";

// ── Login and first-run setup ────────────────────────────────────────────────
export function AdminLogin(c: C, status = 200, opts: { access: boolean; password: boolean } = { access: false, password: true }) {
  return adminPage(c, "Log in", (
    <div class="card" style="max-width:420px; margin:0 auto;">
      <h2>Organizer sign-in</h2>
      {opts.access ? (
        <>
          <p class="lead" style="margin-bottom:1rem;">Sign in with your school account. You'll see the polls you made.</p>
          <a href="/admin" class="btn btn-primary btn-block">Sign in</a>
          <p class="muted small" style="margin-top:0.75rem;">If this page keeps coming back, ask the site admin to add your email to the Cloudflare Access policy for /admin.</p>
        </>
      ) : null}
      {opts.access && opts.password ? <div class="section-label" style="margin-top:1.5rem;">Or the site admin password</div> : null}
      {opts.password ? (
        <form method="post" action="/admin/login">
          <Csrf c={c} />
          <div class="form-group" style="margin-bottom:1rem;">
            <label for="password">Password</label>
            <input type="password" name="password" id="password" autofocus={!opts.access} required autocomplete="current-password" />
          </div>
          <button type="submit" class={`btn ${opts.access ? "btn-ghost" : "btn-primary"} btn-block`}>Log in</button>
        </form>
      ) : null}
    </div>
  ), { status });
}

export function AdminNotAllowed(c: C) {
  return adminPage(c, "Not allowed", (
    <>
      <Nav c={c} crumbs={[["/admin", "All polls"], ["", "Not allowed"]]} />
      <div class="card" style="max-width:560px;">
        <h2>Only super admins can do that</h2>
        <p class="lead">Branding and poll owners are shared by everyone on this site, so only the emails in SUPER_ADMINS can change them. Ask your site admin.</p>
      </div>
    </>
  ), { status: 403 });
}

export function AdminSetup(c: C, problem: string) {
  return adminPage(c, "Set up", (
    <div class="card" style="max-width:560px; margin:0 auto;">
      <div class="eyebrow" style="margin-bottom:0.5rem;">One step left</div>
      <h2>Set the admin password</h2>
      <p class="lead">{problem} Admin stays locked until it is at least 10 characters and not a known default.</p>
      <ol style="margin:0 0 1rem 1.2rem; line-height:1.8;">
        <li>In the Cloudflare dashboard open <strong>Workers &amp; Pages</strong>, then this Worker.</li>
        <li>Go to <strong>Settings → Variables and Secrets</strong> and add a secret named <code>ADMIN_PASSWORD</code>.</li>
        <li>Or from a terminal: <code>npx wrangler secret put ADMIN_PASSWORD</code></li>
        <li>Reload this page.</li>
      </ol>
      <p class="muted small">Running it on your own computer? Put <code>ADMIN_PASSWORD=...</code> in a file named <code>.dev.vars</code> (see <code>.dev.vars.example</code>).</p>
    </div>
  ), { status: 503 });
}

// ── Home ─────────────────────────────────────────────────────────────────────
export function AdminHome(c: C, polls: PollSummary[], books: Book[]) {
  const W = c.get("brand").config.words;
  return adminPage(c, "Polls", (
    <>
      <Nav c={c} crumbs={[["", "Admin"]]}><a href="/admin/books" class="btn btn-ghost btn-sm">Code books</a>{c.get("who")?.superAdmin ? <a href="/admin/brand" class="btn btn-ghost btn-sm">Branding</a> : null}</Nav>
      {c.get("brand").missing && c.get("brand").missing === c.env.BRAND ? (
        <div class="warn-box">BRAND is set to "{c.get("brand").missing}" in wrangler.jsonc, but there is no folder brands/{c.get("brand").missing}/ with a brand.json, so the default look is showing. Check that the spelling matches the folder name exactly (lower case), then deploy again.</div>
      ) : null}
      <div class="card">
        <div class="section-label">Create a poll</div>
        <form method="post" action="/admin/polls/create">
          <Csrf c={c} />
          <div class="form-row">
            <div class="form-group" style="flex:2;">
              <label for="name">Poll name *</label>
              <input type="text" name="name" id="name" placeholder="Spring showcase" required maxlength={200} />
            </div>
            <div class="form-group" style="max-width:110px;">
              <label for="top_n">Picks</label>
              <input type="number" name="top_n" id="top_n" value="5" min="1" max="20" />
            </div>
          </div>
          <fieldset class="mode-pick">
            <legend>Voting mode</legend>
            <label class="mode-card"><input type="radio" name="require_code" value="0" required checked />
              <span><strong>Open</strong>{cap(W.voters)} scan the QR on the screen. No slips. A private window or a second phone can vote again, and it isn't flagged. Fine for a class or a meetup.</span></label>
            <label class="mode-card"><input type="radio" name="require_code" value="1" required />
              <span><strong>Guarded</strong>Each voter needs a printed one-time ballot code. Use it for the big event, or wherever cheating is likely.</span></label>
          </fieldset>
          <div class="form-group" id="book-row" style="margin:0 0 0.75rem; max-width:420px;">
            <label for="book">Code book</label>
            <select name="book" id="book">
              <option value="new">New code book for this poll</option>
              {books.map((b) => <option value={String(b.id)}>{b.name}</option>)}
            </select>
          </div>
          <div class="form-group" style="margin:0 0 0.75rem; max-width:420px;">
            <label for="room">Room check</label>
            <select name="room" id="room">
              <option value="scan" selected>Scan the screen (QR changes every 20 s)</option>
              <option value="pin">Room PIN (4 digits on the screen)</option>
              <option value="none">None (anyone with the link)</option>
            </select>
          </div>
          <label class="check"><input type="checkbox" name="shuffle" value="1" checked />Show {W.entries} in a random order on each ballot, so nothing wins by being first</label>
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label for="description">Description (optional)</label>
            <textarea name="description" id="description" maxlength={2000}></textarea>
          </div>
          <button type="submit" class="btn btn-primary">Create poll</button>
        </form>
        {raw(`<script>(function(){const r=document.getElementById('book-row');const f=()=>{r.style.display=document.querySelector('input[name="require_code"][value="1"]').checked?'':'none'};document.querySelectorAll('input[name="require_code"]').forEach(x=>x.addEventListener('change',f));f();})()</script>`)}
      </div>
      <div class="card">
        <div class="section-label">{c.get("who")?.superAdmin ? "All polls" : "Your polls"} ({polls.length})</div>
        {polls.length ? polls.map((p) => (
          <a href={`/admin/polls/${p.id}`} class="poll-card">
            <div class="info">
              <div class="name">{p.name}</div>
              <div class="meta">{s(p.entries, W.entry, W.entries)} · {s(p.ballots, "ballot")} · created {localTime(c, p.created_at, { month: "short", day: "numeric", year: "numeric" })}{c.get("who")?.superAdmin ? ` · ${ownerLabel(p.owner)}` : ""}</div>
            </div>
            <div class="badges">
              <span class="badge badge-neutral">{p.require_code ? "Ballot codes" : "No codes"}</span>
              <span class={`badge ${p.is_open ? "badge-open" : p.closed_at || p.ballots ? "badge-closed" : "badge-neutral"}`}>{p.is_open ? "OPEN" : p.closed_at || p.ballots ? "CLOSED" : "DRAFT"}</span>
            </div>
          </a>
        )) : <p class="muted small">No polls yet. Create one above.</p>}
      </div>
    </>
  ));
}

// ── Poll ─────────────────────────────────────────────────────────────────────
export interface AdminPollData {
  poll: Poll; entries: Entry[]; counted: number; voided: number; ballotRows: BallotRow[];
  timeline: { minute: string; label: string; count: number; pct: number }[]; peak: number;
  stats: { total: number; used: number; printed: number; unprinted: number; onBallot: number };
  everOpened: boolean; placements: ShownPlacement[]; tiePlaces: number[]; book: Book | null; bookPolls: number;
  books: Book[]; sources: ImportSource[]; sharedPhones: number; codeless: number; qrGroups: { via: string; count: number }[];
  graceLeft: number; door: string; doorLeft: number; urlWarning: string | null; place: number; allBallots: boolean; netcapRefused: number;
}

export function AdminPoll(c: C, d: AdminPollData) {
  const b = c.get("brand").config;
  const W = b.words;
  const { poll, stats } = d;
  const room = poll.require_scan ? "scan" : poll.require_pin ? "pin" : "none";
  const canOpen = d.entries.length > 0 && !(poll.require_code && stats.total <= stats.used);
  return adminPage(c, poll.name, (
    <>
      <Nav c={c} crumbs={[["/admin", "All polls"], ["", poll.name]]}>
        <a href={`/poll/${poll.id}`} target="_blank" class="btn btn-ghost btn-sm">View ballot ↗</a>
      </Nav>

      <nav class="section-jump" aria-label="Sections">
        <a href="#codes">Mode</a><a href="#pin">Room check</a>{d.everOpened ? <a href="#ballots">Ballots</a> : null}<a href="#entries">{W.Entries}</a><a href="#settings">Settings</a>
      </nav>
      <div class="card" data-live="status">
        <div class="section-label">Poll status</div>
        <div class="action-grid" style="margin-bottom:1.25rem;">
          <span class={`badge ${poll.is_open ? "badge-open" : d.everOpened ? "badge-closed" : "badge-neutral"}`}>{poll.is_open ? "Open" : d.everOpened ? "Closed" : "Draft: not opened yet"}</span>
          <span class="badge badge-neutral">{s(d.counted, "ballot")}</span>
          {d.voided ? <span class="badge badge-closed">{d.voided} voided</span> : null}
          {poll.is_open && poll.require_code ? <span class="badge badge-neutral">{stats.onBallot} on the ballot now</span> : null}
          <span class="badge badge-neutral">{poll.require_code ? "Guarded: ballot codes" : "No codes: one per browser"}{poll.require_scan ? " + scan the screen" : poll.require_pin ? " + room PIN" : ""}</span>
          <span class="badge badge-neutral">{s(d.entries.length, W.entry, W.entries)}</span>
          <span class="muted" style="font-size:0.8rem;">Ballot link: <code>/poll/{poll.id}</code></span>
        </div>
        {d.netcapRefused ? (
          <div class="warn-box" style="margin:-0.5rem 0 1rem;">{d.netcapRefused} ballot(s) were turned away by the per-network cap (OPEN_NETWORK_LIMIT) and asked to send again. If that was a full room on one WiFi, raise or remove the cap.</div>
        ) : null}
        {poll.wrong_codes ? (
          <form method="post" action={`/admin/polls/${poll.id}/lockouts/clear`} class="inline-form muted" style="margin:-0.5rem 0 1rem; font-size:0.82rem;">
            <Csrf c={c} />
            <span>{poll.wrong_codes} wrong code(s) or PIN(s) tried. A voter who can't get in can try again after you</span>
            <button class="btn btn-ghost btn-sm">Clear lockouts</button>
          </form>
        ) : null}
        {!d.everOpened ? (
          <ul class="checklist">
            <li class={d.entries.length ? "done" : ""}><span class="box">{d.entries.length ? "✓" : "1"}</span><span class="t">Add {W.entries} ({d.entries.length}) <a href="#add-entries">below</a></span></li>
            {poll.require_code ? (
              <>
                <li class={stats.total ? "done" : ""}><span class="box">{stats.total ? "✓" : "2"}</span><span class="t">Pick a code book with a slip per voter ({stats.total} codes) <a href="#codes">below</a></span></li>
                <li class={stats.printed ? "done" : ""}><span class="box">{stats.printed ? "✓" : "3"}</span><span class="t">Print the slips ({stats.printed} printed) and hand one to each person at the door</span></li>
              </>
            ) : null}
            <li><span class="box">{poll.require_code ? 4 : 2}</span><span class="t">Put the voting screen on the projector, then open the poll</span></li>
          </ul>
        ) : null}
        {/* One primary action per state: open poll, the voting screen; closed with results, the reveal. */}
        <div class="action-grid">
          {poll.is_open ? (
            <>
              <a href={`/admin/polls/${poll.id}/show`} target="_blank" class="btn btn-primary">Show voting screen ↗</a>
              <form method="post" action={`/admin/polls/${poll.id}/close`}
                data-confirm={`Close voting now?${poll.require_code ? (stats.onBallot ? ` ${stats.onBallot} voter(s) have the ballot open; they get ${GRACE_SECONDS} seconds to send it.` : "") : " Ballots not sent yet will be refused."}`}>
                <Csrf c={c} /><button class="btn btn-danger-quiet btn-sm">Close poll</button>
              </form>
            </>
          ) : d.counted > 0 && d.graceLeft ? (
            <span class="badge badge-neutral">Still counting: late ballots for {d.graceLeft} more seconds. Reload to reveal.</span>
          ) : d.counted > 0 && poll.results_visible ? (
            <a href={`/poll/${poll.id}/results?show=1`} target="_blank" class="btn btn-primary">Open projector reveal ↗</a>
          ) : d.counted > 0 ? (
            <a href={`/poll/${poll.id}/results?show=1`} target="_blank" class="btn btn-primary">Start the reveal ↗</a>
          ) : (
            <form method="post" action={`/admin/polls/${poll.id}/open`}>
              <Csrf c={c} />
              <button class="btn btn-primary" disabled={!canOpen} title={canOpen ? undefined : `Add ${W.entries}${poll.require_code ? " and ballot codes" : ""} first`}>
                {d.everOpened ? "Reopen poll" : "Open poll"}
              </button>
            </form>
          )}
        </div>
        <div class="action-grid quiet-actions">
          {!poll.is_open ? <a href={`/admin/polls/${poll.id}/show`} target="_blank" class="btn btn-ghost btn-sm">Voting screen ↗</a> : null}
          {!poll.is_open && (d.counted > 0 || d.everOpened) && !(d.counted === 0) ? (
            <form method="post" action={`/admin/polls/${poll.id}/open`}>
              <Csrf c={c} /><button class="btn btn-ghost btn-sm" disabled={!canOpen}>Reopen poll</button>
            </form>
          ) : null}
          {!poll.is_open && d.counted > 0 && !d.graceLeft && poll.results_visible ? (
            <>
              <a href={`/poll/${poll.id}/results`} target="_blank" class="btn btn-ghost btn-sm">Phone results page ↗</a>
              <form method="post" action={`/admin/polls/${poll.id}/results/toggle`}>
                <Csrf c={c} /><button class="btn btn-ghost btn-sm">Hide results</button>
              </form>
            </>
          ) : null}
          {!poll.is_open && d.counted > 0 && !d.graceLeft && !poll.results_visible ? (
            <form method="post" action={`/admin/polls/${poll.id}/results/toggle`}
              data-confirm={d.tiePlaces.length ? `Place ${d.tiePlaces.join(", ")} was decided by a tie-break. Publish anyway?` : undefined}>
              <Csrf c={c} /><button class="btn btn-ghost btn-sm">Publish results to phones</button>
            </form>
          ) : null}
          {!poll.is_open && d.counted > 0 && !d.graceLeft ? <a href={`/admin/polls/${poll.id}/export/winners`} class="btn btn-ghost btn-sm">Winners CSV</a> : null}
          <form method="post" action={`/admin/polls/${poll.id}/screen/new`} data-confirm="Make a new screen link? The screen that is up now stops working and must be opened again. Use this if someone photographed the projector address bar.">
            <Csrf c={c} /><button class="btn btn-ghost btn-sm">New screen link</button>
          </form>
        </div>
        {poll.results_visible && !poll.is_open ? (
          <p class="muted small" style="margin-top:0.85rem;">Results are public at <code style="user-select:all;">/poll/{poll.id}/results</code></p>
        ) : null}
        {d.urlWarning && (poll.is_open || !d.everOpened) ? <div class="warn-box" style="margin:1rem 0 0;">{d.urlWarning}</div> : null}
        {d.tiePlaces.length && !poll.is_open ? (
          <div class="warn-box" style="margin:1rem 0 0;">
            Place{d.tiePlaces.length > 1 ? "s" : ""} {d.tiePlaces.join(", ")} {d.tiePlaces.length > 1 ? "were" : "was"} decided by a tie-break.
            Read the note in the round breakdown below before you reveal, so you can explain it to the room.
          </div>
        ) : null}
      </div>

      <div class="card" id="codes" data-live="codes">
        <div class="section-label">Voting mode</div>
        <div class="mode-switch" role="group" aria-label="Voting mode">
          {([["open", "Open", `${cap(W.voters)} scan the QR on the screen. A private window or second phone can vote again. Fine for a class or meetup.`],
            ["codes", "Guarded", "Each voter needs a printed one-time code. Use it when cheating is likely."]] as const).map(([value, title, blurb]) => {
            const on = (value === "codes") === !!poll.require_code;
            return (
              <form method="post" action={`/admin/polls/${poll.id}/codes/require`}
                data-confirm={d.counted && !on ? `This poll already has ${d.counted} counted ballot(s). They keep counting after the switch${value === "codes" ? "; you can void the ones without a code from the Ballots list." : "."}` : undefined}>
                <Csrf c={c} /><input type="hidden" name="mode" value={value} />
                <button class={`mode-opt${on ? " on" : ""}`} disabled={on || !!poll.is_open} aria-pressed={on ? "true" : "false"}>
                  <span class="mode-title">{title}{on ? " ✓" : ""}</span><span class="mode-blurb">{blurb}</span>
                </button>
              </form>
            );
          })}
        </div>
        {poll.require_code && d.book ? (
          <>
            <p class="muted" style="font-size:0.85rem; margin-bottom:1rem; line-height:1.55;">
              This poll uses the code book <a href={`/admin/books/${d.book.id}`} style="font-weight:700;">{d.book.name}</a>.
              Each slip votes once in this poll{d.bookPolls > 1 ? `, and once in each of the other ${d.bookPolls - 1} poll(s) using this book` : ""}.
            </p>
            <div class="stat-row">
              <div><div class="n">{stats.total}</div><div class="l">Codes in book</div></div>
              <div><div class="n">{stats.used}</div><div class="l">Voted here</div></div>
              <div><div class="n">{stats.printed}</div><div class="l">Printed</div></div>
              {poll.wrong_codes ? <div><div class="n" style="color:var(--error);">{poll.wrong_codes}</div><div class="l">Wrong codes tried</div></div> : null}
            </div>
            {d.urlWarning ? <div class="warn-box">{d.urlWarning}</div> : null}
            <div class="action-grid">
              <form method="post" action={`/admin/books/${d.book.id}/generate`} class="inline-form">
                <Csrf c={c} /><input type="hidden" name="back" value={`/admin/polls/${poll.id}#codes`} />
                <input type="number" name="count" value={stats.total === 0 ? "40" : "10"} min="1" max="1000" aria-label="How many codes" />
                <button class="btn btn-secondary btn-sm">Generate codes</button>
              </form>
              {stats.unprinted ? <a href={`/admin/books/${d.book.id}/print`} target="_blank" class="btn btn-ghost btn-sm">Print {s(stats.unprinted, "new slip")} ↗</a> : null}
              <a href={`/admin/books/${d.book.id}`} class="btn btn-ghost btn-sm">Manage code book</a>
            </div>
          </>
        ) : poll.require_code ? (
          <div class="warn-box">Codes are required but no code book is picked. Pick one below.</div>
        ) : (
          <p class="muted" style="font-size:0.85rem; line-height:1.55;">A burst of extra ballots shows up in the per-minute strip under Ballots.</p>
        )}
        {!poll.is_open ? (
          <>
            {poll.require_code ? (
              <form method="post" action={`/admin/polls/${poll.id}/book`} class="inline-form" style="margin-top:1rem;">
                <Csrf c={c} />
                <label for="book-pick" style="text-transform:none; letter-spacing:0;">Use code book</label>
                <select name="book" id="book-pick" style="width:auto;">
                  {d.books.map((bk) => <option value={String(bk.id)} selected={poll.book_id === bk.id}>{bk.name}</option>)}
                  <option value="new">New code book for this poll</option>
                </select>
                <button class="btn btn-ghost btn-sm">Switch</button>
              </form>
            ) : null}
            <div class="muted" style="font-size:0.85rem; margin-top:1rem; line-height:1.55;">
              {W.Entry} order: <strong style="color:var(--text);">{poll.shuffle ? "random on each ballot" : "upload order on every ballot"}</strong>.
              {poll.shuffle ? "" : ` The first ${W.entries} on the list get seen most on a phone.`}
            </div>
            <form method="post" action={`/admin/polls/${poll.id}/shuffle`} style="margin-top:0.5rem; display:inline-block;">
              <Csrf c={c} /><button class="btn btn-ghost btn-sm">{poll.shuffle ? "Use upload order" : `Shuffle ${W.entry} order`}</button>
            </form>
          </>
        ) : <p class="muted" style="font-size:0.78rem; margin-top:0.85rem;">Close the poll to change the voting mode or settings.</p>}
      </div>

      <div class="card" id="pin" data-live="pin">
        <div class="section-label">Room check</div>
        <div class="mode-switch three" role="group" aria-label="Room check">
          {([["scan", "Scan the screen", `${cap(W.voters)} must scan the QR on the voting screen. It changes every 20 seconds, so a shared link or photo stops working within a minute.`],
            ["pin", "Room PIN", `${cap(W.voters)} type a 4-digit PIN from the screen. Easy to text to a friend.`],
            ["none", "None", "Anyone with the link can vote."]] as const).map(([value, title, blurb]) => {
            const on = value === room;
            return (
              <form method="post" action={`/admin/polls/${poll.id}/room`}>
                <Csrf c={c} /><input type="hidden" name="mode" value={value} />
                <button class={`mode-opt${on ? " on" : ""}`} disabled={on || !!poll.is_open} aria-pressed={on ? "true" : "false"}>
                  <span class="mode-title">{title}{on ? " ✓" : ""}</span><span class="mode-blurb">{blurb}</span>
                </button>
              </form>
            );
          })}
        </div>
        {poll.require_scan && poll.is_open ? (
          <div class="door-box">
            {d.door ? (
              <>
                <div>
                  <div class="section-label" style="margin:0;">Door code, for one {W.voter}</div>
                  <div class="door-code">{d.door}</div>
                </div>
                <div class="muted" style="flex:1; min-width:200px; font-size:0.82rem; line-height:1.5;">
                  Say it quietly to the {W.voter} who can't scan. They tap "Can't scan?" and type it.
                  It works <strong>once</strong>, for the next {Math.floor(d.doorLeft / 60)}:{String(d.doorLeft % 60).padStart(2, "0")}. Never put it on the projector.
                </div>
              </>
            ) : <div class="muted" style="flex:1; min-width:200px; font-size:0.82rem; line-height:1.5;">A {W.voter} whose phone can't scan? Make a door code: it works once, for 2 minutes.</div>}
            <form method="post" action={`/admin/polls/${poll.id}/door/new`}>
              <Csrf c={c} /><button class={`btn ${d.door ? "btn-ghost" : "btn-secondary"} btn-sm`}>{d.door ? "New door code" : `Let one ${W.voter} in`}</button>
            </form>
          </div>
        ) : null}
        {poll.require_pin && poll.is_open && poll.room_pin ? (
          <div class="action-grid" style="margin-bottom:0.85rem;">
            <div class="big-pin">{poll.room_pin}</div>
            <a href={`/admin/polls/${poll.id}/show`} target="_blank" class="btn btn-primary btn-sm">Show on projector ↗</a>
            <form method="post" action={`/admin/polls/${poll.id}/pin/new`} data-confirm="Make a new PIN? Voters who have not voted yet will need the new one.">
              <Csrf c={c} /><button class="btn btn-ghost btn-sm">New PIN</button>
            </form>
          </div>
        ) : null}
        <p class="muted" style="font-size:0.85rem; line-height:1.55;">
          {room === "scan" ? `Put the voting screen on the projector. Each scan counts once, but a QR link copied off the screen still works for about a minute, so the Ballots list shows how many ballots came from each QR. ${poll.require_code ? "A voter who scans their slip is asked to scan the screen next; their code is kept. " : ""}It doesn't stop someone in the room voting again from a private window${poll.require_code ? "" : "; Guarded mode does"}.`
            : room === "pin" ? "The PIN changes every time the poll opens, which makes voting from home harder. Anyone in the room can still text it to a friend, so press New PIN halfway through a long session."
            : "Pick a room check to make voting from outside the room harder."}
          {poll.is_open ? " Close the poll to change the room check." : ""}
        </p>
      </div>

      {!poll.is_open && d.counted > 0 ? (
        <div class="card">
          <div class="section-label">Results</div>
          {/* Folded until published, so a laptop facing the room doesn't spoil the reveal. */}
          <details class="rounds" open={!!poll.results_visible || d.tiePlaces.length > 0 || d.place !== 1}>
            <summary>{poll.results_visible ? "Standings and round-by-round count" : "Show the results here (only you can see them)"}</summary>
            <div style="margin-bottom:1.25rem;">
              {d.placements.map((p) => (
                <div class={`standing${p.place === 1 ? " first" : ""}`}>
                  <div class="n">{p.place}</div>
                  <div class="t">{p.label}</div>
                </div>
              ))}
            </div>
            <RoundsBreakdown placements={d.placements} place={d.place} base={`/admin/polls/${poll.id}`} />
          </details>
        </div>
      ) : !poll.is_open && d.everOpened ? <div class="card muted" style="text-align:center;">No ballots have been sent yet.</div> : null}

      {d.everOpened ? (
        <div class="card" id="ballots" data-live="ballots">
          <div class="section-label">Ballots ({d.counted} counted{d.voided ? `, ${d.voided} voided` : ""})</div>
          {d.ballotRows.length ? (
            <>
              <p class="muted" style="font-size:0.82rem; margin-bottom:0.75rem; line-height:1.5;">
                Ballots per minute, oldest first. A tall red bar is a burst worth a look: compare it with how many people were in the room.
                Void a ballot to stop it counting. It stays in the list and can be restored.
              </p>
              {poll.require_code && d.codeless ? (
                <form method="post" action={`/admin/polls/${poll.id}/ballots/void-bulk`} class="warn-box inline-form" data-confirm={`Void the ${d.codeless} ballot(s) sent without a code? Each can be restored from the list.`}>
                  <Csrf c={c} /><input type="hidden" name="nocode" value="1" />
                  <span style="flex:1;">{s(d.codeless, "counted ballot")} came in while this poll was Open, without a code. They still count.</span>
                  <button class="btn btn-ghost btn-sm">Void ballots without a code</button>
                </form>
              ) : null}
              {d.qrGroups.length ? (
                <div class="muted" style="margin-bottom:0.85rem; font-size:0.82rem;">
                  <div style="margin-bottom:0.35rem;">Ballots per QR code on the screen. One QR shows for 20 seconds; a count much higher than the people who scanned then is a shared link.</div>
                  {d.qrGroups.slice(0, 6).map((g) => (
                    <form method="post" action={`/admin/polls/${poll.id}/ballots/void-bulk`} class="inline-form" style="margin:0.2rem 0;"
                      data-confirm={`Void the ${g.count} ballot(s) ${g.via === "door" ? "from door codes" : "from this QR"}? Honest ones go too; restore them from the list.`}>
                      <Csrf c={c} /><input type="hidden" name="via" value={g.via} />
                      <span class="mono" style={`min-width:7.5rem; display:inline-block;${g.count >= 15 ? " color:var(--error); font-weight:700;" : ""}`}>{g.via === "door" ? "Door codes" : `QR #${g.via.slice(-4)}`}: {g.count}</span>
                      <button class="btn btn-ghost btn-sm">Void these</button>
                    </form>
                  ))}
                </div>
              ) : null}
              {d.sharedPhones ? (
                <div class="warn-box">
                  {s(d.sharedPhones, "phone")} sent more than one ballot (marked in red, e.g. <span class="mono">#7 ×3</span>).
                  That can be someone lending their phone, or one person voting with collected slips. Ask, then Void if needed.
                </div>
              ) : null}
              <div class="timeline">
                {d.timeline.map((t) => {
                  const hot = d.peak >= 8 && t.count >= d.peak * 0.8;
                  return (
                    <div class="tl-row">
                      <span class="t">{t.label}</span>
                      <span class={`b${hot ? " hot" : ""}`} style={`width:${t.pct * 0.8}%`}></span>
                      <span>{t.count}</span>
                      {hot ? (
                        <form method="post" action={`/admin/polls/${poll.id}/ballots/void-bulk`} style="margin-left:auto;"
                          data-confirm={`Void every counted ballot sent at ${t.label}? Honest ballots from that minute are voided too; restore them one by one from the list.`}>
                          <Csrf c={c} /><input type="hidden" name="minute" value={t.minute} />
                          <button class="btn btn-ghost btn-sm">Void this minute</button>
                        </form>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              <details class="ballot-list" open={!!poll.is_open || !!poll.results_visible || d.allBallots}>
              <summary class="muted small">{poll.is_open || poll.results_visible ? "Ballot list" : "Show the ballot list (it shows everyone's picks, so not on a projector)"}</summary>
              <div class="table-wrap">
                <table class="ballot-table">
                  <thead><tr><th>#</th><th>Time</th><th>Code</th><th>Phone</th><th>Picks</th><th></th></tr></thead>
                  <tbody>
                    {(d.allBallots ? d.ballotRows : d.ballotRows.slice(0, 25)).map((r) => (
                      <tr class={r.voided ? "voided" : ""}>
                        <td class="mono">{r.id}</td>
                        <td class="mono">{localTime(c, r.at, { hour: "numeric", minute: "2-digit", second: "2-digit" })}</td>
                        <td class="mono">{r.code ?? "—"}</td>
                        <td class={`mono${r.phoneCount > 1 ? " hot" : ""}`} title={r.phoneCount > 1 ? `${r.phoneCount} ballots came from this phone` : undefined}>
                          {r.phone ? `#${r.phone}${r.phoneCount > 1 ? ` ×${r.phoneCount}` : ""}` : "—"}
                        </td>
                        <td>{r.picks.join(" › ")}</td>
                        <td>
                          <form method="post" action={`/admin/polls/${poll.id}/ballots/${r.id}/void`}>
                            <Csrf c={c} /><button class="btn btn-ghost btn-sm">{r.voided ? "Restore" : "Void"}</button>
                          </form>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              </details>
              {!d.allBallots && d.ballotRows.length > 25 ? (
                <p class="muted small" style="margin-top:0.6rem;">Showing the newest 25 of {d.ballotRows.length}. <a href={`/admin/polls/${poll.id}?all=1#ballots`}>Show all</a></p>
              ) : null}
              <a href={`/admin/polls/${poll.id}/ballots/export`} class="btn btn-ghost btn-sm" style="margin-top:0.75rem;">Export all ballots CSV</a>
            </>
          ) : <p class="muted small">No ballots yet.</p>}
        </div>
      ) : null}

      {!poll.is_open && d.sources.length ? (
        <div class="card" id="import">
          <div class="section-label">Import winners from other polls</div>
          <p class="muted" style="font-size:0.85rem; margin-bottom:0.85rem; line-height:1.55;">
            For a final round: copy the top {W.entries} from each earlier poll, with all their details. Each notes where it placed.
            Running it again skips {W.entries} already imported.
          </p>
          <form method="post" action={`/admin/polls/${poll.id}/import`}>
            <Csrf c={c} />
            <div style="display:flex; flex-direction:column; gap:0.4rem; margin-bottom:0.85rem;">
              {d.sources.map((src) => (
                <label class="check" style="margin:0;">
                  <input type="checkbox" name="source" value={String(src.id)} aria-label={src.name} disabled={!!src.counting} />
                  {src.name} <span class="muted" style="font-size:0.8rem;">{src.ballots} ballots{src.counting ? " · still counting" : ""}</span>
                </label>
              ))}
            </div>
            <div class="inline-form">
              <label for="import-top" style="text-transform:none; letter-spacing:0;">Top</label>
              <input type="number" name="top" id="import-top" value="3" min="1" max="5" />
              <span class="muted small">from each</span>
              <button class="btn btn-secondary btn-sm">Import winners</button>
            </div>
          </form>
        </div>
      ) : null}

      {poll.is_open ? <div class="card muted small">Close the poll to add, import or remove {W.entries}.</div> : (
        <>
          <div class="card" id="add-entries">
            <div class="section-label">Add {article(W.entry)}</div>
            <form method="post" action={`/admin/polls/${poll.id}/entries/add`}>
              <Csrf c={c} />
              <div class="form-row">
                <div class="form-group" style="flex:2;"><label for="e-title">Title *</label><input type="text" id="e-title" name="title" required maxlength={200} /></div>
                <div class="form-group"><label for="e-creator">{W.creator}</label><input type="text" id="e-creator" name="creator" maxlength={200} /></div>
              </div>
              <div class="form-row">
                <div class="form-group"><label for="e-tags">{W.tags}</label><input type="text" id="e-tags" name="tags" placeholder="comma separated" maxlength={100} /></div>
                <div class="form-group"><label for="e-cat">{W.category}</label><input type="text" id="e-cat" name="category" maxlength={50} /></div>
                <div class="form-group"><label for="e-d1">{W.detail1}</label><input type="text" id="e-d1" name="detail1" maxlength={100} /></div>
                <div class="form-group"><label for="e-d2">{W.detail2}</label><input type="text" id="e-d2" name="detail2" maxlength={50} /></div>
                <div style="display:flex; align-items:flex-end;"><button type="submit" class="btn btn-primary">Add</button></div>
              </div>
            </form>
          </div>
          <div class="card">
            <div class="section-label">Import {W.entries} from CSV</div>
            <p class="muted" style="font-size:0.85rem; margin-bottom:0.85rem; line-height:1.55;">
              Columns: {["title", W.creator, W.tags, W.category, W.detail1, W.detail2].map((h, i) => <>{i ? ", " : ""}<code>{h.toLowerCase()}</code></>)}.
              Only <code>title</code> is required. Put several values in one {W.tags.toLowerCase()} cell with commas between them. Download the template to start.
            </p>
            <form method="post" action={`/admin/polls/${poll.id}/entries/upload`} enctype="multipart/form-data">
              <Csrf c={c} />
              <div class="upload-zone" id="upload-zone" tabindex={0} role="button" aria-label="Choose a CSV file">
                <p>Click to choose a .csv file, or drag one here</p>
                <div id="csv-filename"></div>
                <input type="file" name="csv_file" id="csv-file" accept=".csv" style="display:none;" required />
              </div>
              <div class="action-grid">
                <button type="submit" class="btn btn-secondary">Upload and import</button>
                <a href="/admin/entries/template" class="btn btn-ghost btn-sm">Download template</a>
              </div>
            </form>
          </div>
        </>
      )}

      <div class="card">
        <div class="section-label" id="entries">{W.Entries} on the ballot ({d.entries.length})</div>
        {d.entries.length ? d.entries.map((e) => {
          const cat = categoryStyle(b, e.category);
          const tags = e.tags.split(",").map((t) => t.trim()).filter(Boolean);
          return (
            <div class="entry-row">
              <div class="info">
                <div class="t">{e.title}</div>
                {e.creator ? <div class="sub">{e.creator}</div> : null}
                {e.source ? <div class="sub" style="color:var(--accent);">{e.source}</div> : null}
                {cat || tags.length || e.detail1 || e.detail2 ? (
                  <div class="chips">
                    {tags.map((t) => <span class="chip chip-tag">{t}</span>)}
                    {cat ? <span class="chip chip-cat" style={`--c:${cat.color}`}><span class="dot"></span>{cat.label}</span> : null}
                    {e.detail1 ? <span class="chip chip-d1">{e.detail1}</span> : null}
                    {e.detail2 ? <span class="chip chip-d2">{e.detail2}</span> : null}
                  </div>
                ) : null}
              </div>
              {!poll.is_open && d.counted + d.voided === 0 ? (
                <form method="post" action={`/admin/polls/${poll.id}/entries/${e.id}/delete`} data-confirm={`Remove "${e.title}"?`}>
                  <Csrf c={c} /><button type="submit" class="btn btn-danger btn-sm">Remove</button>
                </form>
              ) : null}
            </div>
          );
        }) : <p class="muted small">Nothing added yet.</p>}
      </div>

      <div class="card">
        <div class="section-label" id="settings">Edit poll details</div>
        <form method="post" action={`/admin/polls/${poll.id}/rename`}>
          <Csrf c={c} />
          <div class="form-group" style="margin-bottom:0.6rem;"><label for="r-name">Poll name</label><input type="text" id="r-name" name="name" value={poll.name} required maxlength={200} /></div>
          <div class="form-group" style="margin-bottom:0.6rem;"><label for="r-desc">Description</label><textarea id="r-desc" name="description" maxlength={2000}>{poll.description}</textarea></div>
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label for="r-top">Picks per voter</label>
            <input type="number" id="r-top" name="top_n" value={String(poll.top_n)} min="1" max="20" style="max-width:100px;" />
            <span class="muted" style="font-size:0.8rem;">{cap(W.voters)} pick their top {s(poll.top_n, W.entry, W.entries)}. Change this before opening the poll.</span>
          </div>
          <button type="submit" class="btn btn-ghost btn-sm">Save changes</button>
        </form>
        {c.get("who")?.superAdmin ? (
          <form method="post" action={`/admin/polls/${poll.id}/owner`} style="margin-top:1.25rem;">
            <Csrf c={c} />
            <div class="form-group" style="margin-bottom:0.6rem;">
              <label for="r-owner">Owner</label>
              <input type="email" id="r-owner" name="owner" value={poll.owner ?? ""} placeholder="professor@school.edu" maxlength={254} style="max-width:360px;" />
              <span class="muted" style="font-size:0.8rem;">The professor who sees and runs this poll. Blank: only super admins see it.</span>
            </div>
            {poll.book_id ? <label class="check"><input type="checkbox" name="with_book" value="1" checked={d.bookPolls <= 1} />Give them its code book too</label> : null}
            <button type="submit" class="btn btn-ghost btn-sm">Change owner</button>
          </form>
        ) : null}
      </div>

      <div class="card danger-zone">
        <div class="section-label">Danger zone</div>
        <p class="muted" style="font-size:0.85rem; margin-bottom:1rem;">These can't be undone. To remove a few bad ballots, use Void in the ballot list instead.</p>
        <div class="action-grid">
          <form method="post" action={`/admin/polls/${poll.id}/ballots/clear`} data-confirm={`Delete ALL ${d.counted + d.voided} ballot(s)? Their slips will work again, so people can re-vote.`}>
            <Csrf c={c} /><button class="btn btn-danger btn-sm">Clear all ballots</button>
          </form>
          <form method="post" action={`/admin/polls/${poll.id}/entries/clear`} data-confirm={`Remove ALL ${W.entries} from this poll?`}>
            <Csrf c={c} /><button class="btn btn-danger btn-sm">Clear all {W.entries}</button>
          </form>
          <form method="post" action={`/admin/polls/${poll.id}/delete`} data-confirm={`Permanently delete this poll, with all its ${W.entries} and ballots?`}>
            <Csrf c={c} /><button class="btn btn-danger btn-sm">Delete entire poll</button>
          </form>
        </div>
      </div>
    </>
  ), { live: !!poll.is_open });
}

// ── Code books ───────────────────────────────────────────────────────────────
export function AdminBooks(c: C, books: BookSummary[]) {
  return adminPage(c, "Code books", (
    <>
      <Nav c={c} crumbs={[["/admin", "All polls"], ["", "Code books"]]} />
      <div class="card">
        <div class="section-label">New code book</div>
        <p class="muted" style="font-size:0.85rem; margin-bottom:1rem; line-height:1.55;">
          A code book is a stack of slips for one audience. Any number of polls can use the same book, and each slip votes once in each of them.
          You can make and print a book before anything is added to vote on.
        </p>
        <form method="post" action="/admin/books/create">
          <Csrf c={c} />
          <div class="form-row">
            <div class="form-group" style="flex:2;"><label for="book-name">Name *</label><input type="text" name="name" id="book-name" placeholder="e.g. Fall showcase audience" required maxlength={200} /></div>
            <div class="form-group" style="max-width:130px;"><label for="book-count">Codes</label><input type="number" name="count" id="book-count" value="40" min="0" max="1000" /></div>
          </div>
          <button class="btn btn-primary">Create code book</button>
        </form>
      </div>
      <div class="card">
        <div class="section-label">All code books ({books.length})</div>
        {books.length ? books.map((bk) => (
          <a href={`/admin/books/${bk.id}`} class="poll-card">
            <div class="info"><div class="name">{bk.name}</div><div class="meta">{bk.codes} codes · {bk.printed} printed · used by {s(bk.polls, "poll")}</div></div>
            <span class="muted">›</span>
          </a>
        )) : <p class="muted small">No code books yet.</p>}
      </div>
    </>
  ));
}

export function AdminBook(c: C, book: Book, d: { total: number; printed: number; unprinted: number; polls: (Poll & { used: number })[]; urlWarning: string | null }) {
  return adminPage(c, book.name, (
    <>
      <Nav c={c} crumbs={[["/admin/books", "Code books"], ["", book.name]]} />
      <div class="card">
        <div class="section-label">Codes</div>
        <div class="stat-row">
          <div><div class="n">{d.total}</div><div class="l">Codes</div></div>
          <div><div class="n">{d.printed}</div><div class="l">Printed</div></div>
          <div><div class="n">{d.unprinted}</div><div class="l">Not printed</div></div>
        </div>
        {d.urlWarning ? <div class="warn-box">{d.urlWarning}</div> : null}
        <div class="action-grid">
          <form method="post" action={`/admin/books/${book.id}/generate`} class="inline-form">
            <Csrf c={c} />
            <input type="number" name="count" value={d.total === 0 ? "40" : "10"} min="1" max="1000" aria-label="How many codes" />
            <button class="btn btn-secondary btn-sm">Generate codes</button>
          </form>
          {d.unprinted ? <a href={`/admin/books/${book.id}/print`} target="_blank" class="btn btn-ghost btn-sm">Print {s(d.unprinted, "new slip")} ↗</a> : null}
          {d.total ? (
            <>
              <a href={`/admin/books/${book.id}/print?all=1`} target="_blank" class="btn btn-ghost btn-sm"
                data-confirm="Reprint every code in this book, including slips already handed out? Only do this if the first printout was lost.">Reprint all</a>
              <form method="post" action={`/admin/books/${book.id}/unused/delete`} data-confirm="Delete every code that has never voted in any poll? Slips already handed out will stop working.">
                <Csrf c={c} /><button class="btn btn-ghost btn-sm">Delete never-used codes</button>
              </form>
            </>
          ) : null}
        </div>
        <p class="muted" style="font-size:0.8rem; margin-top:0.85rem; line-height:1.5;">The QR on each slip opens whichever poll using this book is open at that moment, so one slip works for day 1 and day 2.</p>
      </div>
      <div class="card">
        <div class="section-label">Polls using this book</div>
        {d.polls.length ? d.polls.map((p) => (
          <a href={`/admin/polls/${p.id}`} class="poll-card"><span class="info name">{p.name}</span><span class="muted small">{p.used} voted{p.is_open ? " · open" : ""}</span></a>
        )) : <p class="muted small">No poll uses this book yet. Pick it on a poll's page under Voting mode.</p>}
      </div>
      <div class="card">
        <div class="section-label">Rename</div>
        <form method="post" action={`/admin/books/${book.id}/rename`} class="inline-form">
          <Csrf c={c} /><input type="text" name="name" value={book.name} required maxlength={200} style="flex:1; min-width:200px; width:auto;" aria-label="Code book name" />
          <button class="btn btn-ghost btn-sm">Save</button>
        </form>
        {c.get("who")?.superAdmin ? (
          <form method="post" action={`/admin/books/${book.id}/owner`} class="inline-form" style="margin-top:0.85rem;">
            <Csrf c={c} /><input type="email" name="owner" value={book.owner ?? ""} placeholder="Owner: professor@school.edu" maxlength={254} style="flex:1; min-width:200px; width:auto;" aria-label="Code book owner" />
            <button class="btn btn-ghost btn-sm">Change owner</button>
          </form>
        ) : null}
      </div>
    </>
  ));
}

export function PrintSlips(c: C, book: Book, codes: Code[], d: { reprint: boolean; slipUrl: string; shortUrl: string; urlWarning: string | null }) {
  const b = c.get("brand");
  const css = `* { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: system-ui, sans-serif; background: #fff; color: #111; padding: 16px; }
  .toolbar { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin-bottom: 16px; font-size: 14px; }
  .toolbar button { font: inherit; font-weight: 700; padding: 8px 16px; border-radius: 6px; border: 0; background: #111; color: #fff; cursor: pointer; }
  .sheet { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); }
  .slip { border: 1px dashed #999; padding: 12px 14px; display: flex; gap: 12px; align-items: center; break-inside: avoid; page-break-inside: avoid; min-height: 120px; }
  .qr { width: 84px; height: 84px; flex-shrink: 0; }
  .qr svg { width: 84px; height: 84px; display: block; }
  .org { display: flex; align-items: center; gap: 5px; font-size: 9px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: #555; margin-bottom: 3px; }
  .org svg { width: 14px; height: 14px; }
  .org img { height: 14px; width: auto; max-width: 60px; }
  .poll { font-size: 11px; font-weight: 700; line-height: 1.25; margin-bottom: 4px; }
  .code { font-family: ui-monospace, Menlo, monospace; font-size: 22px; font-weight: 800; letter-spacing: 0.12em; }
  .how { font-size: 10px; color: #444; line-height: 1.35; margin-top: 4px; }
  .how .url { font-family: ui-monospace, Menlo, monospace; font-weight: 700; color: #111; font-size: 11px; overflow-wrap: anywhere; }
  .empty { font-size: 15px; padding: 24px 0; }
  @media print { body { padding: 0; } .toolbar { display: none; } .sheet { grid-template-columns: repeat(3, 1fr); } }`;
  // Slips print on white paper, so a light-on-dark logo would vanish: show it on a dark chip.
  const logoChip = b.config.scheme === "dark" ? `<span style="background:${b.config.colors.bg};border-radius:3px;padding:1px;display:inline-flex">${b.logo}</span>` : b.logo;
  return c.html("<!DOCTYPE html>" + String(
    <html lang="en">
      <head>
        <meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>Ballot slips · {book.name}</title>
        <style>{raw(css)}</style>
      </head>
      <body>
        <div class="toolbar">
          <button onclick="window.print()">Print {codes.length} slips</button>
          <span>{book.name} · {d.reprint ? "reprint of every code in the book" : "new slips only"} · one per person · each code votes once per poll</span>
          {d.urlWarning ? <span style="color:#b00020; font-weight:700; flex-basis:100%;">{d.urlWarning}</span> : null}
        </div>
        {codes.length ? (
          <div class="sheet">
            {codes.map((x) => (
              <div class="slip">
                <div class="qr" data-url={`${d.slipUrl}/${x.code}`} aria-label={`QR code for ballot code ${x.code}`}></div>
                <div>
                  <div class="org">{raw(logoChip)}{b.config.name}</div>
                  <div class="poll">{book.name}</div>
                  <div class="code">{x.code.slice(0, 3)}&#8202;{x.code.slice(3)}</div>
                  <div class="how">Scan, or go to<br /><span class="url">{d.shortUrl}</span><br />and type this code. Keep this slip.</div>
                </div>
              </div>
            ))}
          </div>
        ) : <p class="empty">No new slips to print. Generate more codes on the code book page, or use "Reprint all" there.</p>}
        <script src="/vendor/qrcode.js"></script>
        <script src="/qr.js"></script>
        {raw(`<script>document.querySelectorAll('.qr').forEach(el => drawQr(el, el.dataset.url));</script>`)}
      </body>
    </html>
  ));
}

// ── Voting screen (projector) ────────────────────────────────────────────────
const SCREEN_CSS = `
  body.show .container { padding: 4vh 5vw; max-width: none; min-height: 90vh; display: flex; flex-direction: column; justify-content: center; }
  .stale-msg { display: none; color: var(--error); font-weight: 800; font-size: clamp(1.1rem, 2.1vw, 2.2rem); margin-top: 2vh; }
  body.stale .stale-msg { display: block; }
  body.stale [data-live="state"] { display: none; }
  .offline { display: none !important; color: var(--error); }
  body.stale .offline { display: flex !important; }
  .fs-btn { position: fixed; top: 1rem; right: 1rem; opacity: 0.5; }
  .fs-btn:hover { opacity: 1; }
  :fullscreen .fs-btn, body.fs .fs-btn { display: none; }
  body.stale #qr { visibility: hidden; }
  body.stale .qr-box { opacity: 0.12; }
  .screen { display: grid; grid-template-columns: auto 1fr; gap: 5vw; align-items: center; max-width: 1600px; width: 100%; margin: 0 auto; }
  .screen-brand { display: flex; align-items: center; gap: 0.8rem; margin-bottom: 2vh; font-family: var(--mono); text-transform: uppercase; letter-spacing: .12em; color: var(--muted); font-size: clamp(.8rem, 1.2vw, 1.2rem); }
  .screen-brand svg { width: clamp(28px, 3vw, 48px); height: clamp(28px, 3vw, 48px); }
  .screen-brand img { height: clamp(28px, 3vw, 48px); width: auto; max-width: 30vw; }
  .qr-frame { position: relative; }
  .qr-frame::before, .qr-frame::after { content: ""; position: absolute; width: clamp(18px, 2vw, 34px); height: clamp(18px, 2vw, 34px); border: 3px solid var(--control); pointer-events: none; }
  .qr-frame::before { top: -14px; left: -14px; border-right: 0; border-bottom: 0; }
  .qr-frame::after { bottom: -14px; right: -14px; border-left: 0; border-top: 0; }
  .qr-box { background: #fff; padding: clamp(12px, 1.6vw, 28px); border-radius: min(18px, calc(var(--radius) + 6px)); line-height: 0; transition: opacity 0.4s ease; }
  #qr svg { width: min(38vw, 62vh); height: min(38vw, 62vh); display: block; shape-rendering: crispEdges; }
  .live-eyebrow { font-family: var(--mono); font-size: clamp(1rem, 1.8vw, 1.9rem); font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; display: flex; align-items: center; gap: 0.6em; }
  .live-eyebrow .rec-dot { width: 0.6em; height: 0.6em; }
  .live-eyebrow.open .rec-dot { background: currentColor; box-shadow: 0 0 14px currentColor; }
  .live-eyebrow.open { color: var(--success); }
  .live-eyebrow.wait { color: var(--muted); }
  .live-eyebrow.closed { color: var(--error); }
  .poll-name { font-size: clamp(2.8rem, 6.4vw, 7.5rem); line-height: 0.98; margin: 1.6vh 0 3.5vh; overflow-wrap: anywhere; }
  .how { font-size: clamp(1.1rem, 2.1vw, 2.2rem); line-height: 1.4; }
  .url { font-size: clamp(1.1rem, 2.1vw, 2.2rem); font-weight: 800; color: var(--accent); word-break: break-all; margin-top: 1.2vh; }
  .pin-wrap { margin-top: 4vh; }
  .pin-label { font-family: var(--mono); font-size: clamp(0.9rem, 1.5vw, 1.6rem); color: var(--muted); font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; }
  .pin { font-family: var(--display); font-size: clamp(4rem, 11vw, 12rem); font-weight: 900; letter-spacing: 0.08em; color: var(--accent); line-height: 1; font-variant-numeric: tabular-nums; }
  .note { font-size: clamp(0.8rem, 1vw, 1rem); color: var(--muted); margin-top: 4vh; }
  body.closed-now .qr-frame, body.closed-now .how, body.closed-now .url, body.closed-now [data-live="pin"] { display: none; }
  body.closed-now .screen { grid-template-columns: 1fr; text-align: center; justify-items: center; }
  body.closed-now .live-eyebrow, body.closed-now .screen-brand { justify-content: center; }
  .closed-msg { font-size: clamp(1.4rem, 3vw, 3.2rem); color: var(--muted); margin-top: 1vh; }
  @media (max-aspect-ratio: 1/1) {
    .screen { grid-template-columns: 1fr; text-align: center; justify-items: center; }
    .live-eyebrow, .screen-brand { justify-content: center; }
    #qr svg { width: min(70vw, 45vh); height: min(70vw, 45vh); }
  }`;

const SCREEN_JS = `
  let shownUrl = null;
  function drawLive() {
    const url = document.querySelector('[data-live="qr"]').dataset.url;
    const closed = document.querySelector('[data-live="state"]').dataset.closed === '1';
    document.body.classList.toggle('closed-now', closed);
    if (url === shownUrl || !window.drawQr) return;
    drawQr(document.getElementById('qr'), url);
    shownUrl = url;
  }
  drawLive();
  // Full screen hides the address bar, so nobody photographs this page's link.
  let idle; const fsb = document.getElementById('fs-btn');
  const wake = () => { fsb.style.opacity = ''; clearTimeout(idle); idle = setTimeout(() => { fsb.style.opacity = '0'; }, 3000); };
  document.addEventListener('mousemove', wake); wake();
  document.getElementById('fs-btn').addEventListener('click', () => document.documentElement.requestFullscreen && document.documentElement.requestFullscreen());
  document.addEventListener('fullscreenchange', () => document.body.classList.toggle('fs', !!document.fullscreenElement));
  // Pick up the poll opening or closing, a new PIN or a new QR. If updates stop
  // (network down, link expired) while voting is open, say so instead of leaving
  // a QR up that stops working after a minute.
  // Every 5 s while voting is open, every 20 s otherwise, and it stops once results are published.
  let lastGood = Date.now(), lastTick = 0;
  const tick = setInterval(async () => {
    const st = document.querySelector('[data-live="state"]');
    if (st.dataset.published === '1') { clearInterval(tick); return; }
    if (st.dataset.open !== '1' && Date.now() - lastTick < 20000) return;
    lastTick = Date.now();
    try {
      const r = await fetch(location.pathname, { cache: 'no-store' });
      if (r.ok && !r.redirected) {
        const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
        if (doc.querySelector('[data-live="qr"]')) {
          document.querySelectorAll('[data-live]').forEach(el => {
            const fresh = doc.querySelector('[data-live="' + el.dataset.live + '"]');
            if (fresh && fresh.outerHTML !== el.outerHTML) el.replaceWith(fresh);
          });
          drawLive();
          lastGood = Date.now();
        }
      }
    } catch (e) {}
    const open = document.querySelector('[data-live="state"]').dataset.open === '1';
    document.body.classList.toggle('stale', open && Date.now() - lastGood > 25000);
  }, 5000);`;

export function VotingScreen(c: C, poll: Poll, d: { pollUrl: string; shortUrl: string; urlWarning: string | null; scanStep: number }) {
  const brand = c.get("brand");
  const b = brand.config;
  return page(c, {
    title: `Vote · ${poll.name}`, bodyClass: "compact show", chrome: false,
    head: <style>{raw(SCREEN_CSS)}</style>,
    scripts: <><script src="/vendor/qrcode.js"></script><script src="/qr.js"></script><script>{raw(SCREEN_JS)}</script></>,
  }, (
    <>
      <button class="btn btn-ghost btn-sm fs-btn" type="button" id="fs-btn">Full screen (F11)</button>
      <div class="screen">
        <div class="qr-frame"><div class="qr-box"><div id="qr" aria-label={`QR code for ${d.shortUrl}`}></div></div></div>
        <div>
          <div class="screen-brand">{raw(brand.logo)}<span>{b.name}</span></div>
          <div data-live="state" data-open={poll.is_open ? "1" : "0"} data-closed={!poll.is_open && poll.closed_at ? "1" : "0"} data-published={!poll.is_open && poll.results_visible ? "1" : "0"}>
            {poll.is_open ? <div class="live-eyebrow open"><span class="rec-dot" aria-hidden="true"></span>{b.copy.openKicker}</div>
              : poll.closed_at ? <><div class="live-eyebrow closed">Voting is closed</div><div class="closed-msg">{poll.results_visible ? "The results are in." : "Results in a moment."}</div></>
              : <div class="live-eyebrow wait">Voting opens soon</div>}
          </div>
          <div class="live-eyebrow offline">Screen offline</div>
          <h1 class="poll-name">{poll.name}</h1>
          <div data-live="qr" data-url={d.pollUrl} hidden></div>
          <div class="how">
            {poll.require_scan && poll.require_code ? <>Scan your ballot slip, then scan this code.<br />It changes every few seconds. A photo or a copied link stops working within a minute.</>
              : poll.require_scan ? <>Point your phone camera at this code to vote.<br />It changes every few seconds. A photo or a copied link stops working within a minute.</>
              : poll.require_code ? <>Scan the QR on your ballot slip.<br />Or scan this one and type the code from your slip.</>
              : "Scan with your phone camera to vote."}
          </div>
          {!poll.require_scan ? <div class="url">{d.shortUrl}</div> : null}
          <div data-live="pin">
            {poll.require_pin ? (
              <div class="pin-wrap">
                <div class="pin-label">Room PIN</div>
                {poll.is_open && poll.room_pin ? <div class="pin" aria-label={`Room PIN ${poll.room_pin}`}>{poll.room_pin}</div> : <div class="pin" style="color:var(--muted);">····</div>}
              </div>
            ) : null}
          </div>
          <div class="stale-msg" role="alert">This screen lost its connection. Reload the page (press F5).</div>
        </div>
      </div>
    </>
  ));
}

// ── Branding ─────────────────────────────────────────────────────────────────
export function AdminBrand(c: C, o: BrandOverrides) {
  const brand = c.get("brand"), folder = c.get("folderBrand");
  const b = brand.config, f = folder.config;
  const changed = Object.keys(o).length > 0;
  const previewing = folder.key !== (c.env.BRAND || "open");
  const warnings = contrastWarnings(b.colors);
  const cssVars = Object.fromEntries(COLOR_FIELDS.map(([k, , v]) => [`c_${k}`, v]));
  const Sel = ({ name, value, opts }: { name: string; value: string; opts: [string, string][] }) => (
    <select name={name} id={name}>{opts.map(([v, l]) => <option value={v} selected={v === value}>{l}</option>)}</select>
  );
  const radiusName: Record<string, string> = { "0px": "Square", "4px": "Slight", "8px": "Soft", "12px": "Rounded", "16px": "Very round", "999px": "Pill" };
  return adminPage(c, "Branding", (
    <>
      <Nav c={c} crumbs={[["/admin", "Admin"], ["", "Branding"]]} />
      {previewing ? <div class="warn-box">You are previewing the "{folder.key}" folder with ?brand=. Changes here apply to the live brand ("{c.env.BRAND || "open"}"), not this preview. Open <a href={`?brand=${c.env.BRAND || "open"}`}>the live brand</a> to edit.</div> : null}
      <div class="card">
        <p class="lead" style="margin-top:0;">Change the name, colors, logo and words here. It takes effect for everyone as soon as you save. No code, no redeploy.</p>
        <p class="muted small" style="margin-bottom:0;">These settings sit on top of the <code>{folder.key}</code> brand folder. A blank field or an unchanged value uses the folder's. {changed ? "Reset brings the folder's look back." : "Nothing is changed yet."}</p>
      </div>
      {warnings.length ? <div class="warn-box"><strong>Hard to read:</strong> {warnings.join(" ")}</div> : null}
      <form method="post" action="/admin/brand" enctype="multipart/form-data" id="brand-form">
        <Csrf c={c} />
        <div class="card">
          <div class="section-label">Logo</div>
          <div class="form-row" style="align-items:center;">
            <div class="brand-logo-now" style="background:var(--bg);border:1px solid var(--border);border-radius:var(--radius);padding:12px;line-height:0;">
              <div class="header-logo-svg">{raw(brand.logo)}</div>
            </div>
            <div class="form-group" style="flex:2;">
              <label for="logo_file">Upload a new logo (SVG, PNG, JPG or WebP, up to {LOGO_MAX_BYTES / 1024} KB)</label>
              <input type="file" name="logo_file" id="logo_file" accept=".svg,.png,.jpg,.jpeg,.webp,image/svg+xml,image/png,image/jpeg,image/webp" />
              <p class="muted small">Shown 38 px tall in the header, on the projector, on printed slips and as the tab icon. A square mark reads best small. A transparent background works on any color.</p>
              {brand.logoUrl ? <label class="check"><input type="checkbox" name="logo_remove" value="1" />Remove the uploaded logo and use the folder's</label> : null}
            </div>
          </div>
        </div>
        <div class="card">
          <div class="section-label">Names and links</div>
          <div class="brand-grid">
            {TEXT_FIELDS.map(([k, label, max]) => (
              <div class="form-group">
                <label for={k}>{label}</label>
                <input type={k === "orgUrl" ? "url" : "text"} name={k} id={k} maxlength={max} value={String((b as unknown as Record<string, unknown>)[k] ?? "")}
                  placeholder={String((f as unknown as Record<string, unknown>)[k] ?? "") || "(none)"} required={k === "name"} />
              </div>
            ))}
          </div>
          <p class="muted small">Time zone is a name like America/New_York or Europe/London. An empty tagline or link hides it.</p>
        </div>
        <div class="card">
          <div class="section-label">Colors</div>
          <div class="form-row">
            <div class="form-group"><label for="scheme">Background</label><Sel name="scheme" value={b.scheme} opts={[["dark", "Dark"], ["light", "Light"]]} /></div>
            <div class="form-group"><label for="radius">Card corners</label><Sel name="radius" value={b.radius} opts={[...RADII.map((r): [string, string] => [r, radiusName[r]]), ...(RADII as readonly string[]).includes(b.radius) ? [] : [[b.radius, b.radius] as [string, string]]]} /></div>
            <div class="form-group"><label for="buttonRadius">Button corners</label><Sel name="buttonRadius" value={b.buttonRadius ?? "999px"} opts={[...BUTTON_RADII.map((r): [string, string] => [r, radiusName[r]]), ...(BUTTON_RADII as readonly string[]).includes(b.buttonRadius ?? "999px") ? [] : [[b.buttonRadius!, b.buttonRadius!] as [string, string]]]} /></div>
          </div>
          <div class="brand-colors">
            {COLOR_FIELDS.map(([k, label]) => (
              <label class="brand-color" for={`c_${k}`}>
                <input type="color" name={`c_${k}`} id={`c_${k}`} value={b.colors[k].toLowerCase()} data-var={cssVars[`c_${k}`]} />
                <span>{label}{b.colors[k].toLowerCase() !== f.colors[k].toLowerCase() ? <em class="muted"> · changed</em> : null}</span>
              </label>
            ))}
          </div>
          <p class="muted small">Colors preview on this page as you pick them. Save to apply them everywhere. Keep text readable: the page warns when a pair is under 4.5:1.</p>
        </div>
        <div class="card">
          <div class="section-label">Type</div>
          <div class="brand-grid">
            <div class="form-group"><label for="f_display">Headline font</label><input type="text" name="f_display" id="f_display" value={b.fonts.display} placeholder={f.fonts.display} maxlength={200} /></div>
            <div class="form-group"><label for="f_body">Body font</label><input type="text" name="f_body" id="f_body" value={b.fonts.body} placeholder={f.fonts.body} maxlength={200} /></div>
            <div class="form-group" style="grid-column:1/-1;"><label for="f_css">Web font stylesheet (optional)</label><input type="url" name="f_css" id="f_css" value={b.fonts.css} placeholder="https://fonts.googleapis.com/css2?family=Oswald:wght@700&display=swap" maxlength={500} /></div>
            <div class="form-group"><label for="uppercase">Headlines</label><Sel name="uppercase" value={b.display.uppercase ? "1" : "0"} opts={[["0", "As written"], ["1", "ALL CAPS"]]} /></div>
            <div class="form-group"><label for="grain">Film grain on the background</label><Sel name="grain" value={b.grain ? "1" : "0"} opts={[["0", "Off"], ["1", "On"]]} /></div>
          </div>
          <p class="muted small">Fonts are CSS font lists, like <code>"Oswald", sans-serif</code>. To use a Google font, paste its stylesheet link from fonts.google.com and name the font here.</p>
        </div>
        <div class="card">
          <div class="section-label">Words</div>
          <p class="muted small">What you call things. Every page, the CSV template and its columns use these.</p>
          <div class="brand-grid brand-grid-4">
            {WORD_FIELDS.map((k) => (
              <div class="form-group"><label for={`w_${k}`}>{k}</label><input type="text" name={`w_${k}`} id={`w_${k}`} value={b.words[k]} placeholder={f.words[k]} maxlength={40} /></div>
            ))}
          </div>
        </div>
        <div class="card">
          <div class="section-label">Copy</div>
          <div class="brand-grid">
            {COPY_FIELDS.map(([k, label]) => (
              <div class="form-group"><label for={`k_${k}`}>{label}</label><input type="text" name={`k_${k}`} id={`k_${k}`} value={b.copy[k]} placeholder={f.copy[k] || "(none)"} maxlength={200} /></div>
            ))}
          </div>
        </div>
        <div class="card brand-save">
          <button type="submit" class="btn btn-primary">Save branding</button>
          <a href="/" class="btn btn-ghost" target="_blank" rel="noopener">See the voter page</a>
        </div>
      </form>
      {changed ? (
        <form method="post" action="/admin/brand/reset" class="card danger-zone" onsubmit="return confirm('Undo every change on this page and go back to the folder brand?')">
          <Csrf c={c} />
          <div class="section-label">Start over</div>
          <p class="muted small">Removes every change made here, including an uploaded logo, and goes back to the <code>{folder.key}</code> folder.</p>
          <button class="btn btn-danger-quiet btn-sm">Reset to the folder brand</button>
        </form>
      ) : null}
      <style>{raw(`.brand-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:.75rem 1rem}.brand-grid-4{grid-template-columns:repeat(auto-fill,minmax(150px,1fr))}
.brand-colors{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:.5rem 1rem;margin:.75rem 0}
.brand-color{display:flex;align-items:center;gap:.6rem;font-size:.9rem;cursor:pointer}
.brand-color input{width:44px;height:44px;padding:2px;border:1px solid var(--border);border-radius:8px;background:var(--surface2);flex-shrink:0;cursor:pointer}
.brand-save{display:flex;gap:.75rem;flex-wrap:wrap;position:sticky;bottom:0;z-index:2}`)}</style>
      {raw(`<script>document.querySelectorAll('#brand-form input[type=color]').forEach(function(i){i.addEventListener('input',function(){document.documentElement.style.setProperty(i.dataset.var,i.value)})})</script>`)}
    </>
  ));
}
