// D1 rows and the queries the routes share.
import type { C } from "./ctx";
import { newCode } from "./crypto";
import { sequentialPlacements } from "./tally";

export interface Poll {
  id: number; name: string; description: string;
  is_open: number; results_visible: number; require_code: number; shuffle: number;
  closed_at: number | null; book_id: number | null;
  require_pin: number; room_pin: string | null;
  require_scan: number; room_key: string | null;
  door_code: string | null; door_expires: number | null;
  screen_key: string | null; top_n: number; wrong_codes: number; created_at: number; owner: string | null;
}

export interface Entry {
  id: number; poll_id: number; title: string; creator: string; category: string; tags: string;
  detail1: string; detail2: string; sort_order: number; source: string;
  source_poll_id: number | null; source_entry_id: number | null; created_at: number;
}

export interface Book { id: number; name: string; created_at: number; owner: string | null }
export interface Code { id: number; book_id: number; code: string; created_at: number; printed_at: number | null }
export interface CodeUse { id: number; code_id: number; poll_id: number; opened_at: number | null; used_at: number | null }
export interface Ballot {
  id: number; poll_id: number; voter_token: string; ranking: string; submitted_at: number;
  code_id: number | null; device_id: string | null; voided: number; voided_at: number | null; scan_nonce: string | null;
}

export const db = (c: C) => c.env.DB;

export async function first<T>(c: C, sql: string, ...args: unknown[]): Promise<T | null> {
  return (await db(c).prepare(sql).bind(...args).first<T>()) ?? null;
}
export async function all<T>(c: C, sql: string, ...args: unknown[]): Promise<T[]> {
  return (await db(c).prepare(sql).bind(...args).all<T>()).results;
}
export async function run(c: C, sql: string, ...args: unknown[]) {
  return db(c).prepare(sql).bind(...args).run();
}
export async function count(c: C, sql: string, ...args: unknown[]): Promise<number> {
  const r = await db(c).prepare(sql).bind(...args).first<{ n: number }>();
  return r?.n ?? 0;
}

export const getPoll = (c: C, id: number) => first<Poll>(c, "SELECT * FROM poll WHERE id = ?", id);
export const pollEntries = (c: C, pollId: number) =>
  all<Entry>(c, "SELECT * FROM entry WHERE poll_id = ? ORDER BY sort_order, id", pollId);

export const GRACE_SECONDS = 90;   // ballots already on screen when the poll closes still count
export const DOOR_SECONDS = 120;
export const MAX_CODES_PER_BATCH = 1000;

export function normalizeCode(raw: unknown): string {
  return String(raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
}

export async function findCode(c: C, poll: Poll, code: string): Promise<Code | null> {
  if (!code || !poll.book_id) return null;
  return first<Code>(c, "SELECT * FROM ballot_code WHERE book_id = ? AND code = ?", poll.book_id, code);
}

export async function codeUse(c: C, pollId: number, codeId: number, create = false): Promise<CodeUse | null> {
  if (create) await run(c, "INSERT OR IGNORE INTO code_use (code_id, poll_id) VALUES (?, ?)", codeId, pollId);
  return first<CodeUse>(c, "SELECT * FROM code_use WHERE code_id = ? AND poll_id = ?", codeId, pollId);
}

/** Make `n` codes, unique across every book, so a slip's code alone says which book it is from. */
export async function newCodes(c: C, bookId: number, n: number) {
  const now = Date.now();
  const made = new Set<string>();
  while (made.size < n) made.add(newCode());
  const stmts = [...made].map((code) =>
    db(c).prepare("INSERT OR IGNORE INTO ballot_code (book_id, code, created_at) VALUES (?, ?, ?)").bind(bookId, code, now));
  for (let i = 0; i < stmts.length; i += 100) await db(c).batch(stmts.slice(i, i + 100));
  // A clash with an older code is skipped by INSERT OR IGNORE: top up until the count is right.
  const got = await count(c, "SELECT COUNT(*) AS n FROM ballot_code WHERE book_id = ? AND created_at = ?", bookId, now);
  if (got < n) await newCodes(c, bookId, n - got);
}

export async function bookStats(c: C, poll: Poll) {
  if (!poll.book_id) return { total: 0, used: 0, printed: 0, unprinted: 0, onBallot: 0 };
  const recent = Date.now() - 15 * 60_000;
  const r = await db(c).batch<{ n: number }>([
    db(c).prepare("SELECT COUNT(*) AS n FROM ballot_code WHERE book_id = ?").bind(poll.book_id),
    db(c).prepare("SELECT COUNT(*) AS n FROM code_use WHERE poll_id = ? AND used_at IS NOT NULL").bind(poll.id),
    db(c).prepare("SELECT COUNT(*) AS n FROM ballot_code WHERE book_id = ? AND printed_at IS NOT NULL").bind(poll.book_id),
    db(c).prepare("SELECT COUNT(*) AS n FROM code_use WHERE poll_id = ? AND used_at IS NULL AND opened_at >= ?").bind(poll.id, recent),
  ]);
  const [total, used, printed, onBallot] = r.map((x) => x.results[0]?.n ?? 0);
  return { total, used, printed, unprinted: total - printed, onBallot };
}

/** A voter who loaded the ballot before Close may still submit for a short while. */
export function inGrace(poll: Poll, use: CodeUse | null, now = Date.now()): boolean {
  if (poll.is_open) return true;
  if (poll.results_visible) return false; // once results are public, the count never changes
  if (!(poll.require_code && poll.closed_at && use && use.opened_at)) return false;
  return use.opened_at <= poll.closed_at && now - poll.closed_at < GRACE_SECONDS * 1000; // strictly inside, so "0 seconds left" means no late ballot can land
}

/** Seconds left in the grace window after Close (0 when results are final). */
export function stillCounting(poll: Poll, now = Date.now()): number {
  if (poll.is_open || !poll.closed_at || !poll.require_code) return 0;
  return Math.max(0, Math.floor(GRACE_SECONDS - (now - poll.closed_at) / 1000));
}

/** id -> label. Titles that appear more than once get the creator's name added. */
export function entryLabels(entries: Entry[]): Map<number, string> {
  const seen = new Map<string, number>();
  for (const e of entries) {
    const k = e.title.trim().toLowerCase();
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  const out = new Map<number, string>();
  for (const e of entries) {
    const dup = (seen.get(e.title.trim().toLowerCase()) ?? 0) > 1;
    out.set(e.id, dup ? `${e.title} (${e.creator || "#" + e.id})` : e.title);
  }
  return out;
}

export interface ShownRow { id: number; title: string; count: number; out: boolean; win: boolean }
export interface ShownRound { rows: ShownRow[]; exhausted: number; total: number; eliminated: string[]; winner: string | null; note: string | null }
export interface ShownPlacement { place: number; entryId: number; label: string; creator: string; rounds: ShownRound[] }

export async function countedRankings(c: C, pollId: number): Promise<number[][]> {
  const rows = await all<{ ranking: string }>(c, "SELECT ranking FROM ballot WHERE poll_id = ? AND voided = 0", pollId);
  return rows.map((r) => JSON.parse(r.ranking));
}

/** Tally for display: sequential IRV, five places, draws fixed by the poll id. */
export async function computeResults(c: C, poll: Poll, entries: Entry[]): Promise<ShownPlacement[]> {
  const labels = entryLabels(entries);
  const byId = new Map(entries.map((e) => [e.id, e]));
  const raw = sequentialPlacements(await countedRankings(c, poll.id), entries.map((e) => e.id), 5, poll.id);
  const label = (id: number) => labels.get(id) ?? "(removed)";
  return raw.map((p) => ({
    place: p.place,
    entryId: p.entryId,
    label: label(p.entryId),
    // the label already names the creator when two entries share a title
    creator: label(p.entryId) === byId.get(p.entryId)?.title ? byId.get(p.entryId)?.creator ?? "" : "",
    rounds: p.rounds.map((rd) => {
      const rows = [...rd.counts].map(([id, n]) => ({ id, title: label(id), count: n, out: rd.eliminated.includes(id), win: id === rd.winner }));
      rows.sort((a, b) => b.count - a.count || a.title.toLowerCase().localeCompare(b.title.toLowerCase()));
      return {
        rows, exhausted: rd.exhausted, total: rd.total,
        eliminated: rd.eliminated.map(label),
        winner: rd.winner !== null ? label(rd.winner) : null,
        note: rd.note,
      };
    }),
  }));
}

export function ordinal(n: number): string {
  const s = n % 100 >= 10 && n % 100 <= 20 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${s}`;
}

// Building an Intl.DateTimeFormat is slow; a page formats hundreds of times, so keep them.
const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(locale: string, tz: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${tz}|${JSON.stringify(opts)}`;
  let f = fmtCache.get(key);
  if (!f) {
    try { f = new Intl.DateTimeFormat(locale, { timeZone: tz, ...opts }); }
    catch { f = new Intl.DateTimeFormat(locale, { timeZone: "UTC", ...opts }); }
    fmtCache.set(key, f);
  }
  return f;
}

export function localTime(c: C, ms: number, opts: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" }): string {
  return fmt("en-US", c.get("brand").config.timeZone || c.env.DISPLAY_TZ || "UTC", opts).format(new Date(ms));
}

/** "2026-11-29T14:05" in the display time zone, for one-minute buckets. */
export function localMinute(c: C, ms: number): string {
  const parts = fmt("en-CA", c.get("brand").config.timeZone || c.env.DISPLAY_TZ || "UTC", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${g("year")}-${g("month")}-${g("day")}T${g("hour")}:${g("minute")}`;
}
