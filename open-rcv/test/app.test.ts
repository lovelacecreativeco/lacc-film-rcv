// Port of tests/test_app.py (the Flask app's 69 HTTP tests). Each it() title
// starts with the Flask test name so the two suites can be mapped one to one.
import { describe, it, expect, beforeEach } from "vitest";
import { env, createExecutionContext } from "cloudflare:test";
import worker from "../src/index"; // only for the weak-secrets test: bindings differ per call
import { Browser, BASE, DB, makePoll, adminBrowser, follow, ADMIN_PW, TEST_SECRET } from "./helpers";

const T = 120_000; // the flood tests send 1000+ requests

// ── Fixtures (conftest + make_poll / cast / counted from test_app.py) ────────

beforeEach(async () => {
  // Flask's fresh_db: drop everything, and clear the rate limiters.
  await DB.batch(["hit", "ballot", "code_use", "entry", "poll", "ballot_code", "code_book", "settings"]
    .map((t) => DB.prepare(`DELETE FROM ${t}`)));
});

const ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function randomCode() {
  let s = "";
  for (let i = 0; i < 6; i++) s += ALPHA[Math.floor(Math.random() * ALPHA.length)];
  return s;
}

async function newBook(name = "Test codes") {
  return (await DB.prepare("INSERT INTO code_book (name, created_at) VALUES (?, ?) RETURNING id").bind(name, Date.now()).first<{ id: number }>())!.id;
}

async function newCodes(bookId: number, n: number) {
  const made: string[] = [];
  while (made.length < n) {
    const code = randomCode();
    const r = await DB.prepare("INSERT OR IGNORE INTO ballot_code (book_id, code, created_at) VALUES (?, ?, ?)").bind(bookId, code, Date.now()).run();
    if (r.meta.changes === 1) made.push(code);
  }
  return made;
}

interface PollOpts {
  requireCode?: boolean; topN?: number; films?: string[]; codes?: number; open?: boolean;
  bookId?: number | null; requirePin?: boolean;
}

/** make_poll(): poll "Test", entries with creator S0, S1..., codes in its own book. */
async function fpoll(o: PollOpts = {}) {
  const requireCode = o.requireCode ?? true, open = o.open ?? true, requirePin = o.requirePin ?? false;
  const films = o.films ?? ["A", "B", "C", "D"];
  const codes = o.codes ?? 5;
  let bookId: number | null = o.bookId ?? null;
  if (!bookId && requireCode) bookId = await newBook();
  const pid = await makePoll({
    name: "Test", top_n: o.topN ?? 3, require_code: requireCode ? 1 : 0, require_pin: requirePin ? 1 : 0,
    book_id: bookId, is_open: open ? 1 : 0, room_pin: open && requirePin ? "4321" : null,
  });
  const ids: number[] = [];
  for (const [i, t] of films.entries()) {
    const r = await DB.prepare("INSERT INTO entry (poll_id, title, creator, sort_order, created_at) VALUES (?,?,?,?,?) RETURNING id")
      .bind(pid, t, `S${i}`, i, Date.now()).first<{ id: number }>();
    ids.push(r!.id);
  }
  const made = codes && bookId ? await newCodes(bookId, codes) : [];
  return { pid, ids, codes: made };
}

const bookOf = async (pid: number) => (await DB.prepare("SELECT book_id FROM poll WHERE id = ?").bind(pid).first<{ book_id: number }>())!.book_id;
const pollRow = async (pid: number) => (await DB.prepare("SELECT * FROM poll WHERE id = ?").bind(pid).first<any>())!;
const setPoll = (pid: number, sql: string, ...args: unknown[]) => DB.prepare(`UPDATE poll SET ${sql} WHERE id = ?`).bind(...args, pid).run();
const counted = async (pid: number) =>
  (await DB.prepare("SELECT COUNT(*) AS n FROM ballot WHERE poll_id = ? AND voided = 0").bind(pid).first<{ n: number }>())!.n;
const entryCount = async (pid: number) =>
  (await DB.prepare("SELECT COUNT(*) AS n FROM entry WHERE poll_id = ?").bind(pid).first<{ n: number }>())!.n;

/** cast(): a new browser unless one is given, opens the ballot, then posts it. */
async function cast(pid: number, ranking: unknown[], code?: string, client?: Browser) {
  const c = client ?? new Browser();
  const url = `/poll/${pid}` + (code ? `?code=${encodeURIComponent(code)}` : "");
  const tok = await c.csrf(url);
  const data: Record<string, string> = { ranking: JSON.stringify(ranking), csrf_token: tok };
  if (code) data.code = code;
  return c.post(`/poll/${pid}/vote`, data);
}
/** HTML text with the entities the JSX renderer writes turned back into characters. */
const unescape = (html: string) => html.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const thanks = (r: { location: string | null }) => !!r.location?.endsWith("/thanks");

/** POST then follow the redirect, like follow_redirects=True. */
async function postFollow(b: Browser, path: string, data: Record<string, string>) {
  const r = await b.post(path, data);
  if (r.status >= 300 && r.status < 400 && r.location) {
    const u = new URL(r.location, BASE);
    return follow(b, u.pathname + u.search);
  }
  return r;
}

async function hmacHex(secret: string, msg: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function scanPoll(o: { requireCode?: boolean; codes?: number } = {}) {
  const p = await fpoll({ requireCode: o.requireCode ?? false, codes: o.codes ?? 0 });
  await setPoll(p.pid, "require_scan = 1, room_key = 'k1'");
  return p;
}

async function screenLink(pid: number, nowMs = Date.now()) {
  const p = await pollRow(pid);
  const step = Math.floor(nowMs / 1000 / 20);
  return `/in/${pid}/${step}-${(await hmacHex(TEST_SECRET, `${pid}:${p.room_key}:${step}`)).slice(0, 12)}`;
}

/** Many first-time visitors on one IP, each trying a made-up code. */
async function flood(pid: number, n = 1001) {
  for (let i = 0; i < n; i += 25) {
    await Promise.all(Array.from({ length: Math.min(25, n - i) }, (_, j) =>
      new Browser().get(`/poll/${pid}?code=ZZ${String(i + j).padStart(4, "0")}`)));
  }
}

// ── The must-not-break property: one code, one counted ballot ────────────────
describe("one code, one counted ballot", () => {
  it("test_fifty_private_windows_one_code_one_ballot", async () => {
    const { pid, ids, codes } = await fpoll();
    const results: (string | null)[] = [];
    for (let i = 0; i < 50; i++) results.push((await cast(pid, [ids[0]], codes[0])).location);
    expect(results[0]).toMatch(/\/thanks$/);
    expect(results.slice(1).every((r) => !r?.endsWith("/thanks"))).toBe(true);
    expect(await counted(pid)).toBe(1);
  }, T);

  it("test_no_code_no_ballot", async () => {
    const { pid, ids } = await fpoll();
    const c = new Browser();
    const tok = await c.csrf(`/poll/${pid}`);
    const r = await c.post(`/poll/${pid}/vote`, { ranking: JSON.stringify([ids[0]]), csrf_token: tok });
    expect(thanks(r)).toBe(false);
    expect(await counted(pid)).toBe(0);
  });

  it("test_each_code_votes_once_even_from_one_phone", async () => {
    const { pid, ids, codes } = await fpoll({ codes: 3 });
    const phone = new Browser();
    for (const code of codes) expect(thanks(await cast(pid, [ids[1]], code, phone))).toBe(true);
    expect(await counted(pid)).toBe(3);
  });

  it("test_code_from_another_poll_rejected", async () => {
    const { codes: codes1 } = await fpoll();
    const { pid: pid2, ids: ids2 } = await fpoll();
    expect(thanks(await cast(pid2, [ids2[0]], codes1[0]))).toBe(false);
    expect(await counted(pid2)).toBe(0);
  });

  it("test_code_is_case_and_space_insensitive", async () => {
    const { pid, ids, codes } = await fpoll();
    const messy = codes[0].slice(0, 3).toLowerCase() + " " + codes[0].slice(3).toLowerCase();
    expect(thanks(await cast(pid, [ids[0]], messy))).toBe(true);
  });

  it("test_wrong_codes_are_rate_limited_per_phone", async () => {
    const { pid, ids, codes } = await fpoll();
    const guesser = new Browser();
    for (let i = 0; i < 10; i++) await cast(pid, [ids[0]], `ZZZZ${String(i).padStart(2, "0")}`, guesser);
    expect((await guesser.get(`/poll/${pid}?code=ZZZZ99`)).text).toContain("Too many wrong codes");
    // ...but a real code always works
    expect(thanks(await cast(pid, [ids[0]], codes[0], guesser))).toBe(true);
  });

  it("test_one_student_cannot_lock_out_the_room", async () => {
    const { pid, ids, codes } = await fpoll({ codes: 12 });
    const guesser = new Browser();
    for (let i = 0; i < 60; i++) await cast(pid, [ids[0]], `ZZ${String(i).padStart(4, "0")}`, guesser);
    let ok = 0;
    for (const c of codes.slice(0, 10)) ok += thanks(await cast(pid, [ids[1]], c)) ? 1 : 0;
    expect(ok).toBe(10);
  }, T);

  it("test_used_code_retry_does_not_count_as_guessing", async () => {
    const { pid, ids, codes } = await fpoll();
    await cast(pid, [ids[0]], codes[0]);
    for (let i = 0; i < 15; i++) await cast(pid, [ids[0]], codes[0]);
    // Flask: wrong_codes_seen[pid]; the port keeps the count on poll.wrong_codes
    expect((await pollRow(pid)).wrong_codes).toBe(0);
  });
});

// ── Malformed rankings ───────────────────────────────────────────────────────
describe("malformed rankings", () => {
  for (const bad of ["repeat", "too_many", "string", "float", "bool", "foreign", "empty"]) {
    it(`test_malformed_ranking_rejected[${bad}]`, async () => {
      const { pid, ids, codes } = await fpoll({ topN: 3 });
      const rk = ({
        repeat: [ids[0], ids[0]], too_many: ids.slice(0, 4), string: [String(ids[0])],
        float: [ids[0] + 0.5], bool: [true], foreign: [99999], empty: [],
      } as Record<string, unknown[]>)[bad];
      expect(thanks(await cast(pid, rk, codes[0]))).toBe(false);
      expect(await counted(pid)).toBe(0);
      const burned = await DB.prepare("SELECT COUNT(*) AS n FROM code_use WHERE used_at IS NOT NULL").first<{ n: number }>();
      expect(burned!.n).toBe(0);
    });
  }
});

// ── Cookie-only mode ─────────────────────────────────────────────────────────
describe("cookie-only mode", () => {
  it("test_cookie_mode_same_browser_blocked", async () => {
    const { pid, ids } = await fpoll({ requireCode: false, codes: 0 });
    const c = new Browser();
    expect(thanks(await cast(pid, [ids[0]], undefined, c))).toBe(true);
    expect(thanks(await cast(pid, [ids[0]], undefined, c))).toBe(false);
    expect(await counted(pid)).toBe(1);
  });

  it("test_bogus_long_cookie_ignored", async () => {
    const { pid, ids } = await fpoll({ requireCode: false, codes: 0 });
    const c = new Browser();
    c.jar.set(`rcv_voter_${pid}`, "x".repeat(200));
    expect(thanks(await cast(pid, [ids[0]], undefined, c))).toBe(true);
  });
});

// ── Admin protections ────────────────────────────────────────────────────────
describe("admin protections", () => {
  it("test_post_without_csrf_rejected", async () => {
    const c = await adminBrowser();
    const { pid } = await fpoll({ open: false });
    const res = await c.req(`/admin/polls/${pid}/ballots/clear`, {
      method: "POST", body: "", headers: { Origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
    });
    expect(res.status).toBe(400);
  });

  it("test_student_cannot_lock_out_admin", async () => {
    const student = new Browser();
    for (let i = 0; i < 5; i++) await student.post("/admin/login", { password: "nope" }, "/admin/login");
    await adminBrowser(); // throws unless the login worked
  });

  it("test_login_lockout_after_five_failures", async () => {
    const c = new Browser();
    for (let i = 0; i < 5; i++) await c.post("/admin/login", { password: "nope" }, "/admin/login");
    const r = await c.post("/admin/login", { password: ADMIN_PW }, "/admin/login");
    expect(r.status).toBe(429);
  });

  it("test_results_hidden_while_open", async () => {
    await adminBrowser();
    const { pid } = await fpoll();
    await setPoll(pid, "results_visible = 1");
    const html = (await new Browser().get(`/poll/${pid}/results`)).text;
    expect(html).not.toContain("Show how the votes were counted");
    expect(html).toContain("Voting");
  });

  it("test_open_resets_results_visible", async () => {
    const c = await adminBrowser();
    const { pid } = await fpoll({ open: false });
    await setPoll(pid, "results_visible = 1");
    await c.post(`/admin/polls/${pid}/open`, {}, `/admin/polls/${pid}`);
    const p = await pollRow(pid);
    expect(p.is_open).toBe(1);
    expect(p.results_visible).toBe(0);
  });

  it("test_cannot_delete_film_while_open", async () => {
    const c = await adminBrowser();
    const { pid, ids } = await fpoll();
    await c.post(`/admin/polls/${pid}/entries/${ids[0]}/delete`, {}, `/admin/polls/${pid}`);
    expect(await entryCount(pid)).toBe(4);
  });

  it("test_void_removes_ballot_from_tally_and_restore_brings_it_back", async () => {
    const c = await adminBrowser();
    const { pid, ids, codes } = await fpoll();
    await cast(pid, [ids[0]], codes[0]); await cast(pid, [ids[1]], codes[1]); await cast(pid, [ids[1]], codes[2]);
    const bid = (await DB.prepare("SELECT id FROM ballot WHERE poll_id = ? ORDER BY id DESC").bind(pid).first<{ id: number }>())!.id;
    const tok = await c.csrf(`/admin/polls/${pid}`);
    await c.post(`/admin/polls/${pid}/ballots/${bid}/void`, { csrf_token: tok });
    expect(await counted(pid)).toBe(2);
    await c.post(`/admin/polls/${pid}/ballots/${bid}/void`, { csrf_token: tok });
    expect(await counted(pid)).toBe(3);
  });

  it("test_admin_page_and_print_render", async () => {
    const c = await adminBrowser();
    const { pid, ids, codes } = await fpoll();
    await cast(pid, [ids[0]], codes[0]);
    const html = (await c.get(`/admin/polls/${pid}`)).text;
    expect(html).toContain(codes[0]);
    expect(html).toContain("Void");
    expect((await c.get(`/admin/books/${await bookOf(pid)}/print`)).text).toContain(codes[1]);
  });

  it("test_duplicate_titles_shown_apart_in_export", async () => {
    const c = await adminBrowser();
    const { pid, ids, codes } = await fpoll({ films: ["Untitled", "Untitled", "Static"], codes: 3 });
    await cast(pid, [ids[0], ids[1]], codes[0]); await cast(pid, [ids[0]], codes[1]); await cast(pid, [ids[1]], codes[2]);
    await setPoll(pid, "is_open = 0");
    const r = await c.get(`/admin/polls/${pid}/export/winners`);
    const rows = r.text.trim().split(/\r?\n/).slice(1);
    const students = rows.map((row) => row.split(",")[1]);
    expect(students.slice(0, 2)).toEqual(["S0", "S1"]);
  });

  // Flask refuses to import with a default SECRET_KEY / ADMIN_PASSWORD. A Worker
  // can't refuse to start, so the port instead (a) makes its own SECRET_KEY and
  // keeps it in D1, and (b) shows a setup page in place of admin while
  // ADMIN_PASSWORD is a known default. Bindings are fixed per test run, so this
  // calls the app directly with the weak values.
  it("test_refuses_default_secrets (equivalent: setup page + generated SECRET_KEY)", async () => {
    const weak = { ...(env as any), SECRET_KEY: "change-me-in-prod", ADMIN_PASSWORD: "admin123", ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" };
    const call = (path: string) => worker.fetch(new Request(BASE + path, { headers: { "cf-connecting-ip": "10.9.9.9" } }), weak, createExecutionContext());
    const r = await call("/admin/login");
    expect(r.status).toBe(503);
    const html = await r.text();
    expect(html).toContain("ADMIN_PASSWORD");
    expect(html).not.toContain('name="password"');
    expect((await call("/admin")).headers.get("location")).toBe("/admin/login");
    const row = await DB.prepare("SELECT value FROM settings WHERE key = 'secret_key'").first<{ value: string }>();
    expect(row?.value).toMatch(/^[0-9a-f]{64}$/);
    expect(row!.value).not.toBe("change-me-in-prod");
  });
});

// ── Round 2: honest voters must not see errors ───────────────────────────────
describe("round 2", () => {
  it("test_back_after_vote_shows_receipt_not_error", async () => {
    const { pid, ids, codes } = await fpoll();
    const phone = new Browser();
    await cast(pid, [ids[0], ids[1]], codes[0], phone);
    const html = (await phone.get(`/poll/${pid}?code=${codes[0]}`)).text;
    expect(html).toContain("Your ballot is in");
    expect(html).not.toContain("already used");
    expect(html).toContain("A");
    expect(html).toContain(codes[0].slice(0, 3));
  });

  it("test_used_code_on_another_phone_is_still_refused", async () => {
    const { pid, ids, codes } = await fpoll();
    await cast(pid, [ids[0]], codes[0]);
    expect((await new Browser().get(`/poll/${pid}?code=${codes[0]}`)).text).toContain("already used");
  });

  it("test_double_submit_lands_on_thanks", async () => {
    const { pid, ids, codes } = await fpoll();
    const phone = new Browser();
    const tok = await phone.csrf(`/poll/${pid}?code=${codes[0]}`);
    const data = { ranking: JSON.stringify([ids[0]]), csrf_token: tok, code: codes[0] };
    expect(thanks(await phone.post(`/poll/${pid}/vote`, data))).toBe(true);
    expect(thanks(await phone.post(`/poll/${pid}/vote`, data))).toBe(true);
    expect(await counted(pid)).toBe(1);
  });

  it("test_ballot_open_at_close_gets_grace_period", async () => {
    const c = await adminBrowser();
    const { pid, ids, codes } = await fpoll();
    const phone = new Browser();
    const tok = await phone.csrf(`/poll/${pid}?code=${codes[0]}`); // opened before close
    await c.post(`/admin/polls/${pid}/close`, {}, `/admin/polls/${pid}`);
    const r = await phone.post(`/poll/${pid}/vote`, { ranking: JSON.stringify([ids[0]]), csrf_token: tok, code: codes[0] });
    expect(thanks(r)).toBe(true);
    // a code first opened after close gets nothing
    const late = new Browser();
    const tok2 = await late.csrf(`/poll/${pid}?code=${codes[1]}`);
    const r2 = await late.post(`/poll/${pid}/vote`, { ranking: JSON.stringify([ids[0]]), csrf_token: tok2, code: codes[1] });
    expect(thanks(r2)).toBe(false);
    expect(await counted(pid)).toBe(1);
  });

  it("test_grace_period_expires", async () => {
    const { pid, ids, codes } = await fpoll();
    const phone = new Browser();
    const tok = await phone.csrf(`/poll/${pid}?code=${codes[0]}`);
    await setPoll(pid, "is_open = 0, closed_at = ?", Date.now() - (90 + 5) * 1000);
    const r = await phone.post(`/poll/${pid}/vote`, { ranking: JSON.stringify([ids[0]]), csrf_token: tok, code: codes[0] });
    expect(thanks(r)).toBe(false);
  });

  it("test_projector_view_renders_places", async () => {
    await adminBrowser();
    const { pid, ids, codes } = await fpoll();
    await cast(pid, [ids[2]], codes[0]); await cast(pid, [ids[2]], codes[1]);
    await setPoll(pid, "is_open = 0, results_visible = 1");
    const html = (await new Browser().get(`/poll/${pid}/results?show=1`)).text;
    expect(html).toContain('data-place="1"');
    expect(html).toContain(">C<");
  });

  it("test_ballot_copy_never_invites_voting_for_others", async () => {
    const { pid, ids, codes } = await fpoll();
    const phone = new Browser();
    await cast(pid, [ids[0]], codes[0], phone);
    expect((await phone.get(`/poll/${pid}`)).text.toLowerCase()).not.toContain("vote for someone else");
  });
});

// ── Round 3 ──────────────────────────────────────────────────────────────────
describe("round 3", () => {
  it("test_admin_sees_ballots_from_one_phone", async () => {
    const c = await adminBrowser();
    const { pid, ids, codes } = await fpoll();
    const phone = new Browser();
    await cast(pid, [ids[0]], codes[0], phone);
    await cast(pid, [ids[0]], codes[1], phone);
    await cast(pid, [ids[1]], codes[2]);
    const html = (await c.get(`/admin/polls/${pid}`)).text;
    expect(html).toContain("×2");
    expect(html).toContain("1 phone sent more than one ballot");
  });

  it("test_reveal_and_export_wait_for_grace", async () => {
    const c = await adminBrowser();
    const { pid, ids, codes } = await fpoll();
    await cast(pid, [ids[0]], codes[0]);
    await c.post(`/admin/polls/${pid}/close`, {}, `/admin/polls/${pid}`);
    await c.post(`/admin/polls/${pid}/results/toggle`, {}, `/admin/polls/${pid}`);
    expect((await pollRow(pid)).results_visible).toBe(0);
    expect((await c.get(`/admin/polls/${pid}/export/winners`)).status).toBe(302);
  });

  it("test_print_marks_codes_and_skips_printed_ones", async () => {
    const c = await adminBrowser();
    const { pid, codes } = await fpoll({ codes: 3 });
    const book = await bookOf(pid);
    const first = (await c.get(`/admin/books/${book}/print`)).text;
    expect(codes.every((code) => first.includes(code))).toBe(true);
    const second = (await c.get(`/admin/books/${book}/print`)).text;
    expect(codes.some((code) => second.includes(code))).toBe(false);
    expect((await c.get(`/admin/books/${book}/print?all=1`)).text).toContain(codes[0]);
  });

  // Flask sets PUBLIC_URL with monkeypatch. Worker bindings are fixed, so this
  // uses the request's own address (also https://vote.example.edu), which the
  // port uses when PUBLIC_URL is blank.
  it("test_print_uses_public_url", async () => {
    const c = await adminBrowser();
    const { pid, codes } = await fpoll({ codes: 1 });
    const html = (await c.get(`/admin/books/${await bookOf(pid)}/print`)).text;
    expect(html).toContain(`https://vote.example.edu/v/${codes[0]}`);
    expect(html).toContain("vote.example.edu/v<");
  });

  it("test_clear_ballots_frees_their_codes", async () => {
    const c = await adminBrowser();
    const { pid, ids, codes } = await fpoll();
    await cast(pid, [ids[0]], codes[0]);
    await setPoll(pid, "is_open = 0");
    await c.post(`/admin/polls/${pid}/ballots/clear`, {}, `/admin/polls/${pid}`);
    const n = await DB.prepare("SELECT COUNT(*) AS n FROM code_use WHERE poll_id = ?").bind(pid).first<{ n: number }>();
    expect(n!.n).toBe(0);
  });

  // Flask checks for "Cinema" (the LACC brand); the port's default brand is "OpenRCV".
  it("test_styled_404", async () => {
    const html = (await new Browser().get("/poll/99999")).text;
    expect(html).toContain("Page not found");
    expect(html).toContain("OpenRCV");
  });

  it("test_racing_submits_from_one_phone_both_land_on_thanks", async () => {
    const { pid, ids, codes } = await fpoll();
    const phone = new Browser();
    const tok = await phone.csrf(`/poll/${pid}?code=${codes[0]}`);
    const before = phone.jar.get("rcv_s")!;
    const data = { ranking: JSON.stringify([ids[0]]), csrf_token: tok, code: codes[0] };
    const first = await phone.post(`/poll/${pid}/vote`, data);
    // simulate the loser's cookie overwriting the winner's: no receipt, no device cookie
    phone.jar.set("rcv_s", before);
    phone.jar.delete("rcv_device");
    const second = await phone.post(`/poll/${pid}/vote`, data);
    expect(thanks(first)).toBe(true);
    expect(thanks(second)).toBe(true);
    expect(await counted(pid)).toBe(1);
  });
});

// ── Code books, room PIN, import winners ─────────────────────────────────────
describe("code books, room PIN, import", () => {
  it("test_one_slip_votes_once_in_each_poll_of_its_book", async () => {
    const { pid: day1, ids: ids1, codes } = await fpoll({ codes: 3 });
    const { pid: day2, ids: ids2 } = await fpoll({ codes: 0, bookId: await bookOf(day1) });
    const phone = new Browser();
    expect(thanks(await cast(day1, [ids1[0]], codes[0], phone))).toBe(true);
    expect(thanks(await cast(day2, [ids2[0]], codes[0], phone))).toBe(true);
    expect(thanks(await cast(day2, [ids2[1]], codes[0]))).toBe(false);
    expect(await counted(day1)).toBe(1);
    expect(await counted(day2)).toBe(1);
  });

  it("test_code_from_another_book_is_rejected", async () => {
    const { codes: codesA } = await fpoll();
    const { pid: b, ids: idsB } = await fpoll();
    expect(thanks(await cast(b, [idsB[0]], codesA[0]))).toBe(false);
  });

  it("test_slip_link_goes_to_the_open_poll_of_its_book", async () => {
    const { pid: day1, codes } = await fpoll({ open: false });
    const { pid: day2 } = await fpoll({ codes: 0, bookId: await bookOf(day1) });
    const r = await new Browser().get(`/v/${codes[0]}`);
    expect(r.location).toMatch(new RegExp(`/poll/${day2}\\?code=${codes[0]}$`));
    await setPoll(day2, "is_open = 0");
    expect(unescape((await new Browser().get(`/v/${codes[0]}`)).text)).toContain("isn't open right now");
  });

  it("test_codes_can_be_made_before_films", async () => {
    const c = await adminBrowser();
    const r = await c.post("/admin/books/create", { name: "Cinema 002", count: "25" }, "/admin/books");
    expect(r.status).toBe(302);
    const book = (await DB.prepare("SELECT id FROM code_book WHERE name = 'Cinema 002'").first<{ id: number }>())!;
    const n = await DB.prepare("SELECT COUNT(*) AS n FROM ballot_code WHERE book_id = ?").bind(book.id).first<{ n: number }>();
    expect(n!.n).toBe(25);
    const tok = await c.csrf("/admin");
    await c.post("/admin/polls/create", { name: "Cinema 002 Best of", require_code: "1", book: String(book.id), csrf_token: tok });
    const p = await DB.prepare("SELECT book_id FROM poll WHERE name = 'Cinema 002 Best of'").first<{ book_id: number }>();
    expect(p!.book_id).toBe(book.id);
  });

  it("test_room_pin_required_before_voting", async () => {
    const { pid, ids, codes } = await fpoll({ requirePin: true });
    const phone = new Browser();
    let html = (await phone.get(`/poll/${pid}?code=${codes[0]}`)).text;
    expect(html).toContain("Room PIN");
    expect(html).not.toContain('id="ballot-form"');
    // posting without the PIN is refused
    let tok = await phone.csrf("/admin/login");
    let r = await phone.post(`/poll/${pid}/vote`, { ranking: JSON.stringify([ids[0]]), csrf_token: tok, code: codes[0] });
    expect(thanks(r)).toBe(false);
    expect((await phone.get(`/poll/${pid}?code=${codes[0]}&pin=1111`)).text).toContain("the room PIN. Check the number");
    html = (await phone.get(`/poll/${pid}?code=${codes[0]}&pin=4321`)).text;
    expect(html).toContain('id="ballot-form"');
    tok = /name="csrf_token" value="([^"]+)"/.exec(html)![1];
    r = await phone.post(`/poll/${pid}/vote`, { ranking: JSON.stringify([ids[0]]), csrf_token: tok, code: codes[0] });
    expect(thanks(r)).toBe(true);
  });

  it("test_reopening_makes_a_new_pin", async () => {
    const c = await adminBrowser();
    const { pid } = await fpoll({ requirePin: true, open: false });
    const tok = await c.csrf(`/admin/polls/${pid}`);
    await c.post(`/admin/polls/${pid}/open`, { csrf_token: tok });
    const first = (await pollRow(pid)).room_pin;
    expect(first).toBeTruthy();
    expect(first).toHaveLength(4);
    await c.post(`/admin/polls/${pid}/close`, { csrf_token: tok });
    const pins = new Set<string>([first]);
    for (let i = 0; i < 5; i++) {
      await c.post(`/admin/polls/${pid}/open`, { csrf_token: tok });
      pins.add((await pollRow(pid)).room_pin);
      await c.post(`/admin/polls/${pid}/close`, { csrf_token: tok });
    }
    expect(pins.size).toBeGreaterThan(1);
  });

  it("test_import_top_three_from_class_polls", async () => {
    const c = await adminBrowser();
    const { pid: cls, ids, codes } = await fpoll({ codes: 6 });
    for (const rk of [[ids[0]], [ids[0]], [ids[0]], [ids[1]], [ids[1]], [ids[2]]]) await cast(cls, rk, codes.pop());
    await setPoll(cls, "is_open = 0");
    const { pid: final } = await fpoll({ films: [], codes: 0, open: false });
    const tok = await c.csrf(`/admin/polls/${final}`);
    await c.post(`/admin/polls/${final}/import`, { source: String(cls), top: "3", csrf_token: tok });
    const got = (await DB.prepare("SELECT * FROM entry WHERE poll_id = ? ORDER BY sort_order").bind(final).all<any>()).results;
    expect(got.map((f) => f.title)).toEqual(["A", "B", "C"]);
    expect(got[0].source.startsWith("1st place")).toBe(true);
    expect(got[0].creator).toBe("S0");
    // running it again adds nothing
    await c.post(`/admin/polls/${final}/import`, { source: String(cls), top: "3", csrf_token: tok });
    expect(await entryCount(final)).toBe(3);
  });

  it("test_import_refuses_open_poll", async () => {
    const c = await adminBrowser();
    const { pid: cls, ids, codes } = await fpoll();
    await cast(cls, [ids[0]], codes[0]);
    const { pid: final } = await fpoll({ films: [], codes: 0, open: false });
    await c.post(`/admin/polls/${final}/import`, { source: String(cls) }, `/admin/polls/${final}`);
    expect(await entryCount(final)).toBe(0);
  });

  it("test_code_book_pages_render", async () => {
    const c = await adminBrowser();
    const { pid } = await fpoll();
    expect((await c.get("/admin/books")).text).toContain("Test codes");
    expect((await c.get(`/admin/books/${await bookOf(pid)}`)).text).toContain("Polls using this book");
    expect((await c.get(`/admin/polls/${pid}`)).text).toContain("Room PIN");
  });

  it("test_create_open_poll_needs_no_codes", async () => {
    const c = await adminBrowser();
    const tok = await c.csrf("/admin");
    await c.post("/admin/polls/create", { name: "Cinema 001 class vote", require_code: "0", csrf_token: tok });
    const p = (await DB.prepare("SELECT * FROM poll WHERE name = 'Cinema 001 class vote'").first<any>())!;
    expect(p.require_code).toBe(0);
    expect(p.book_id).toBeNull();
    const fid = (await DB.prepare("INSERT INTO entry (poll_id, title, creator, created_at) VALUES (?, 'Only film', 'S', ?) RETURNING id")
      .bind(p.id, Date.now()).first<{ id: number }>())!.id;
    await c.post(`/admin/polls/${p.id}/open`, { csrf_token: tok });
    expect((await pollRow(p.id)).is_open).toBe(1);
    expect(thanks(await cast(p.id, [fid]))).toBe(true);
    expect(await counted(p.id)).toBe(1);
  });

  it("test_mode_switch_sets_mode_and_is_locked_while_open", async () => {
    const c = await adminBrowser();
    const { pid } = await fpoll({ requireCode: false, codes: 0, open: false });
    const tok = await c.csrf(`/admin/polls/${pid}`);
    for (let i = 0; i < 2; i++) await c.post(`/admin/polls/${pid}/codes/require`, { mode: "codes", csrf_token: tok });
    let p = await pollRow(pid);
    expect(p.require_code).toBe(1);
    expect(p.book_id).toBeTruthy();
    await c.post(`/admin/polls/${pid}/codes/require`, { mode: "open", csrf_token: tok });
    p = await pollRow(pid);
    expect(p.require_code).toBe(0);
    await setPoll(pid, "is_open = 1");
    await c.post(`/admin/polls/${pid}/codes/require`, { mode: "codes", csrf_token: tok });
    expect((await pollRow(pid)).require_code).toBe(0);
  });

  it("test_voting_screen_shows_poll_qr_and_pin", async () => {
    const c = await adminBrowser();
    const { pid } = await fpoll({ requireCode: false, codes: 0, requirePin: true });
    const html = (await follow(c, `/admin/polls/${pid}/show`)).text;
    expect(html).toContain(`/poll/${pid}"`);
    expect(html).toContain("4321");
    expect(html).not.toContain("One ballot per phone");
    expect((await c.get(`/admin/polls/${pid}/pin/show`)).location).toMatch(new RegExp(`/admin/polls/${pid}/show$`));
    // voters can't see the PIN screen
    expect((await new Browser().get(`/admin/polls/${pid}/show`)).status).toBe(302);
  });

  it("test_scripted_flood_never_blocks_a_valid_code_or_pin", async () => {
    const { pid, ids, codes } = await fpoll({ requirePin: true });
    await flood(pid);
    const phone = new Browser();
    const html = (await phone.get(`/poll/${pid}?code=${codes[0]}&pin=4321`)).text;
    expect(html).toContain('id="ballot-form"');
    const tok = /name="csrf_token" value="([^"]+)"/.exec(html)![1];
    const r = await phone.post(`/poll/${pid}/vote`, { ranking: JSON.stringify([ids[0]]), csrf_token: tok, code: codes[0] });
    expect(thanks(r)).toBe(true);
    expect((await new Browser().get(`/poll/${pid}?code=ZZZZZZ`)).text).toContain("Too many wrong");
  }, T);

  it("test_clear_lockouts", async () => {
    const c = await adminBrowser();
    const { pid } = await fpoll();
    await flood(pid);
    await c.post(`/admin/polls/${pid}/lockouts/clear`, {}, `/admin/polls/${pid}`);
    expect((await new Browser().get(`/poll/${pid}?code=ZZZZZZ`)).text).toContain("valid for this poll");
  }, T);

  it("test_slip_page_says_the_same_for_any_code_when_nothing_is_open", async () => {
    const { codes } = await fpoll({ open: false });
    const real = (await new Browser().get(`/v/${codes[0]}`)).text;
    const fake = (await new Browser().get("/v/ZZZZZZ")).text;
    expect(real).toContain("Keep your slip");
    expect(fake).toContain("Keep your slip");
  });

  it("test_organizer_laptop_logs_in_during_a_password_flood", async () => {
    const laptop = await adminBrowser(); // has logged in before
    await laptop.post("/admin/logout", {}, "/admin");
    for (let i = 0; i < 101; i += 25) {
      await Promise.all(Array.from({ length: Math.min(25, 101 - i) }, () =>
        new Browser().post("/admin/login", { password: "nope" }, "/admin/login")));
    }
    const stranger = new Browser();
    expect((await stranger.post("/admin/login", { password: ADMIN_PW }, "/admin/login")).status).toBe(429);
    const r = await laptop.post("/admin/login", { password: ADMIN_PW }, "/admin/login");
    expect(r.status).toBe(302);
    expect(r.location).toMatch(/\/admin$/);
  }, T);

  it("test_pin_toggle_locked_while_open", async () => {
    const c = await adminBrowser();
    const { pid } = await fpoll({ requirePin: true });
    const tok = await c.csrf(`/admin/polls/${pid}`);
    await c.post(`/admin/polls/${pid}/pin`, { csrf_token: tok });
    // the port moved the toggle to /room (mode=none|pin|scan): it must be locked too
    await c.post(`/admin/polls/${pid}/room`, { mode: "none", csrf_token: tok });
    const p = await pollRow(pid);
    expect(p.require_pin).toBe(1);
    expect(p.room_pin).toBe("4321");
  });

  it("test_voting_screen_says_closed_after_close", async () => {
    const c = await adminBrowser();
    const { pid } = await fpoll({ requireCode: false, codes: 0, open: false });
    expect((await follow(c, `/admin/polls/${pid}/show`)).text).toContain("Voting opens soon");
    const tok = await c.csrf(`/admin/polls/${pid}`);
    await c.post(`/admin/polls/${pid}/open`, { csrf_token: tok });
    await c.post(`/admin/polls/${pid}/close`, { csrf_token: tok });
    expect((await follow(c, `/admin/polls/${pid}/show`)).text).toContain("Voting is closed");
  });

  it("test_reimport_updates_places_after_voids", async () => {
    const c = await adminBrowser();
    const { pid: cls, ids, codes } = await fpoll({ codes: 8 });
    for (const rk of [[ids[0]], [ids[0]], [ids[0]], [ids[1]], [ids[1]], [ids[2]], [ids[3]], [ids[3]]]) await cast(cls, rk, codes.pop());
    await setPoll(cls, "is_open = 0");
    const { pid: fin } = await fpoll({ films: [], codes: 0, open: false });
    const tok = await c.csrf(`/admin/polls/${fin}`);
    await c.post(`/admin/polls/${fin}/import`, { source: String(cls), top: "2", csrf_token: tok });
    const titles = async () => (await DB.prepare("SELECT title FROM entry WHERE poll_id = ?").bind(fin).all<{ title: string }>()).results.map((r) => r.title);
    const first = (await titles()).sort();
    expect(JSON.stringify(first) === '["A","B"]' || JSON.stringify(first) === '["A","D"]').toBe(true);
    // void every ballot for A: A drops out
    await DB.prepare("UPDATE ballot SET voided = 1 WHERE poll_id = ? AND ranking = ?").bind(cls, JSON.stringify([ids[0]])).run();
    const html = (await postFollow(c, `/admin/polls/${fin}/import`, { source: String(cls), top: "2", csrf_token: tok })).text;
    expect(html).toContain("No longer in the top 2");
    expect(html).toContain("A");
    const now = await titles();
    expect(now.length).toBe(3);
    expect(new Set(now).size).toBe(3);
    const b = (await DB.prepare("SELECT source FROM entry WHERE poll_id = ? AND title = 'B'").bind(fin).first<{ source: string }>())!;
    expect(b.source.endsWith("place, Test")).toBe(true);
  });

  it("test_import_says_when_a_poll_has_fewer_placed", async () => {
    const c = await adminBrowser();
    const { pid: cls, ids, codes } = await fpoll({ films: ["A", "B"], codes: 2 });
    await cast(cls, [ids[0]], codes[0]);
    await setPoll(cls, "is_open = 0");
    const { pid: fin } = await fpoll({ films: [], codes: 0, open: false });
    const tok = await c.csrf(`/admin/polls/${fin}`);
    const html = (await postFollow(c, `/admin/polls/${fin}/import`, { source: String(cls), top: "3", csrf_token: tok })).text;
    expect(html).toContain("has only");
  });

  it("test_void_ballots_without_a_code_after_switching_to_guarded", async () => {
    const c = await adminBrowser();
    const { pid, ids } = await fpoll({ requireCode: false, codes: 0 });
    for (let i = 0; i < 5; i++) await cast(pid, [ids[0]]);
    const tok = await c.csrf(`/admin/polls/${pid}`);
    await c.post(`/admin/polls/${pid}/close`, { csrf_token: tok });
    await c.post(`/admin/polls/${pid}/codes/require`, { mode: "codes", csrf_token: tok });
    expect((await c.get(`/admin/polls/${pid}`)).text).toContain("without a code");
    await c.post(`/admin/polls/${pid}/ballots/void-bulk`, { nocode: "1", csrf_token: tok });
    expect(await counted(pid)).toBe(0);
  });

  it("test_void_one_minute", async () => {
    const c = await adminBrowser();
    const { pid, ids } = await fpoll({ requireCode: false, codes: 0 });
    for (let i = 0; i < 4; i++) await cast(pid, [ids[0]]);
    const at = (await DB.prepare("SELECT submitted_at FROM ballot WHERE poll_id = ? ORDER BY id").bind(pid).first<{ submitted_at: number }>())!.submitted_at;
    // local minute in DISPLAY_TZ (wrangler.jsonc: America/Los_Angeles)
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date(at));
    const g = (t: string) => parts.find((p) => p.type === t)!.value;
    const minute = `${g("year")}-${g("month")}-${g("day")}T${g("hour")}:${g("minute")}`;
    const tok = await c.csrf(`/admin/polls/${pid}`);
    await c.post(`/admin/polls/${pid}/ballots/void-bulk`, { minute, csrf_token: tok });
    expect(await counted(pid)).toBeLessThanOrEqual(1); // a test running across a minute boundary may leave one
  });
});

// ── Scan the screen, door codes, screen link ─────────────────────────────────
describe("scan the screen", () => {
  it("test_scan_required_and_copied_link_does_not_vote", async () => {
    const { pid, ids } = await scanPoll();
    const friend = new Browser("10.0.0.2"); // got /poll/<id> from a group chat
    expect((await friend.get(`/poll/${pid}`)).text).toContain("Scan the QR on the screen");
    expect(thanks(await cast(pid, [ids[0]], undefined, friend))).toBe(false);
    const phone = new Browser();
    const r = await phone.get(await screenLink(pid));
    expect(r.location).toMatch(new RegExp(`/poll/${pid}$`)); // clean link, no token
    expect(thanks(await cast(pid, [ids[0]], undefined, phone))).toBe(true);
    expect(await counted(pid)).toBe(1);
  });

  it("test_old_screen_qr_expires", async () => {
    const { pid, ids } = await scanPoll();
    const stale = await screenLink(pid, Date.now() - (20 * 3 + 1) * 1000);
    const phone = new Browser();
    expect((await phone.get(stale)).location).toContain("scan=expired");
    expect((await phone.get(`/poll/${pid}?scan=expired`)).text).toContain("expired");
    expect(thanks(await cast(pid, [ids[0]], undefined, phone))).toBe(false);
    const forged = `/in/${pid}/${Math.floor(Date.now() / 1000 / 20)}-000000000000`;
    expect((await new Browser().get(forged)).location).toContain("scan=expired");
  });

  it("test_reopening_needs_a_new_scan", async () => {
    const c = await adminBrowser();
    const { pid } = await scanPoll();
    const phone = new Browser();
    await phone.get(await screenLink(pid));
    const tok = await c.csrf(`/admin/polls/${pid}`);
    await c.post(`/admin/polls/${pid}/close`, { csrf_token: tok });
    await c.post(`/admin/polls/${pid}/open`, { csrf_token: tok });
    expect((await phone.get(`/poll/${pid}`)).text).toContain("Scan the QR on the screen");
  });

  it("test_slip_then_screen_keeps_the_code", async () => {
    const { pid, ids, codes } = await scanPoll({ requireCode: true, codes: 3 });
    const phone = new Browser();
    expect((await phone.get(`/poll/${pid}?code=${codes[0]}`)).text).toContain("Now scan the QR on the screen");
    const r = await phone.get(await screenLink(pid));
    expect(r.location).toContain(`code=${codes[0]}`);
    expect(thanks(await cast(pid, [ids[0]], codes[0], phone))).toBe(true);
  });

  it("test_voting_screen_shows_rotating_link_and_room_setting", async () => {
    const c = await adminBrowser();
    const { pid } = await scanPoll();
    const html = (await follow(c, `/admin/polls/${pid}/show`)).text;
    expect(html).toContain(`/in/${pid}/`);
    expect(html).toContain("stops working within a minute");
    await setPoll(pid, "is_open = 0");
    const tok = await c.csrf(`/admin/polls/${pid}`);
    await c.post(`/admin/polls/${pid}/room`, { mode: "pin", csrf_token: tok });
    const p = await pollRow(pid);
    expect(p.require_pin).toBe(1);
    expect(p.require_scan).toBe(0);
  });

  it("test_screen_keeps_working_after_admin_logout", async () => {
    const c = await adminBrowser();
    const { pid } = await scanPoll();
    const screen = (await c.get(`/admin/polls/${pid}/show`)).location!;
    expect(screen).toContain("/screen/");
    const tok = await c.csrf(`/admin/polls/${pid}`);
    await c.post("/admin/logout", { csrf_token: tok });
    const html = (await c.get(new URL(screen, BASE).pathname)).text;
    expect(html).toContain(`/in/${pid}/`);
    expect(html).toContain("lost its connection");
    expect((await new Browser().get("/screen/forged-token")).status).toBe(404);
  });

  it("test_door_code_lets_one_student_in_once", async () => {
    const c = await adminBrowser();
    const { pid, ids } = await scanPoll();
    const tok = await c.csrf(`/admin/polls/${pid}`);
    await c.post(`/admin/polls/${pid}/door/new`, { csrf_token: tok });
    const code = (await pollRow(pid)).door_code as string;
    expect(code).toBeTruthy();
    expect((await c.get(`/admin/polls/${pid}`)).text).toContain(code);
    expect((await follow(c, `/admin/polls/${pid}/show`)).text).not.toContain(code);
    const phone = new Browser("10.0.0.3");
    expect((await phone.get(`/poll/${pid}?door=ZZZZZZ`)).text).toContain("works once");
    const r = await phone.get(`/poll/${pid}?door=${code}`);
    expect(r.location).toMatch(new RegExp(`/poll/${pid}$`)); // door code not left in the address bar
    expect(thanks(await cast(pid, [ids[0]], undefined, phone))).toBe(true);
    // the same code read aloud or posted in a chat does nothing more
    const friend = new Browser("10.0.0.4");
    expect((await friend.get(`/poll/${pid}?door=${code}`)).text).toContain("works once");
    expect(thanks(await cast(pid, [ids[0]], undefined, friend))).toBe(false);
    // an expired code doesn't work
    await c.post(`/admin/polls/${pid}/door/new`, { csrf_token: tok });
    await setPoll(pid, "door_expires = ?", Date.now() - 1000);
    const code2 = (await pollRow(pid)).door_code as string;
    expect((await new Browser("10.0.0.5").get(`/poll/${pid}?door=${code2}`)).text).toContain("works once");
  });

  it("test_ballots_grouped_by_qr_and_voidable", async () => {
    const c = await adminBrowser();
    const { pid, ids } = await scanPoll();
    const link = await screenLink(pid);
    for (let i = 0; i < 6; i++) {
      const jar = new Browser();
      await jar.get(link);
      await cast(pid, [ids[0]], undefined, jar);
    }
    expect(await counted(pid)).toBe(6);
    expect((await c.get(`/admin/polls/${pid}`)).text).toContain(": 6</span>");
    const via = link.split("/").pop()!.split("-")[0];
    const tok = await c.csrf(`/admin/polls/${pid}`);
    await c.post(`/admin/polls/${pid}/ballots/void-bulk`, { via, csrf_token: tok });
    expect(await counted(pid)).toBe(0);
  });

  it("test_new_screen_link_kills_the_old_one", async () => {
    const c = await adminBrowser();
    const { pid } = await scanPoll();
    const path = (loc: string | null) => new URL(loc!, BASE).pathname;
    const old = path((await c.get(`/admin/polls/${pid}/show`)).location);
    expect((await new Browser().get(old)).status).toBe(200);
    const tok = await c.csrf(`/admin/polls/${pid}`);
    await c.post(`/admin/polls/${pid}/screen/new`, { csrf_token: tok });
    expect((await new Browser().get(old)).status).toBe(404);
    expect((await new Browser().get(path((await c.get(`/admin/polls/${pid}/show`)).location))).status).toBe(200);
  });

  it("test_back_after_open_vote_shows_receipt", async () => {
    const { pid, ids } = await fpoll({ requireCode: false, codes: 0 });
    const phone = new Browser();
    await cast(pid, [ids[0]], undefined, phone);
    expect((await phone.get(`/poll/${pid}`)).text.toLowerCase()).toContain("receipt");
  });

  it("test_one_scan_sends_one_ballot_in_open_mode", async () => {
    const { pid, ids } = await scanPoll();
    const phone = new Browser();
    await phone.get(await screenLink(pid));
    const tok = await phone.csrf(`/poll/${pid}`);
    const saved = phone.jar.get("rcv_s")!;
    let landed = 0;
    for (let i = 0; i < 5; i++) {
      const jar = new Browser();
      jar.jar.set("rcv_s", saved);
      const r = await jar.post(`/poll/${pid}/vote`, { ranking: JSON.stringify([ids[0]]), csrf_token: tok });
      landed += thanks(r) ? 1 : 0;
    }
    expect(landed).toBe(1);
    expect(await counted(pid)).toBe(1);
  });

  it("test_wifi_wide_lockout_says_wifi_not_phone", async () => {
    const { pid } = await fpoll();
    await flood(pid);
    const html = (await new Browser().get(`/poll/${pid}?code=ZZZZZZ`)).text;
    expect(html).toContain("on this WiFi");
    expect(html).not.toContain("from this phone");
  }, T);
});
