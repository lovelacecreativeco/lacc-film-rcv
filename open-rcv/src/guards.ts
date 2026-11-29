// Voting guardrails: rate limits on wrong guesses, room PIN, scan the screen,
// door codes and ballot receipts. Ported from the Flask app one for one.
import { clientIp, sess, sessionKey, touch, type C } from "./ctx";
import { hmacHex, randBelow, randomHex, safeEqual } from "./crypto";
import { run, count, type Poll } from "./db";

// ── Rate limits ──────────────────────────────────────────────────────────────
// School WiFi puts everyone behind one IP, so a limit must never refuse a right
// answer: a valid code, the right PIN, or the admin password from a laptop that
// has logged in before. The limits only refuse further WRONG guesses.
// Guessing is hopeless anyway: 31^6 = 887M codes, 10+ character admin password.
// Kept in D1 (not memory), because a Worker has many short-lived copies.
export const LIMITS = {
  loginSession: [5, 600],
  loginIp: [100, 600],
  codeSession: [10, 600],
  codeIp: [1000, 600],
} as const;
type Limit = keyof typeof LIMITS;

async function blocked(c: C, which: Limit, key: string): Promise<boolean> {
  const [limit, windowS] = LIMITS[which];
  const n = await count(c, "SELECT COUNT(*) AS n FROM hit WHERE bucket = ? AND at > ?", `${which}:${key}`, c.get("now") - windowS * 1000);
  return n >= limit;
}

async function hit(c: C, which: Limit, key: string) {
  await run(c, "INSERT INTO hit (bucket, at) VALUES (?, ?)", `${which}:${key}`, c.get("now"));
  if (randBelow(50) === 0) await run(c, "DELETE FROM hit WHERE at < ?", c.get("now") - 3600_000);
}

export async function codeSessionBlocked(c: C) { return blocked(c, "codeSession", sessionKey(c)); }

export async function codeGuessingBlocked(c: C): Promise<boolean> {
  return (await blocked(c, "codeSession", sessionKey(c))) || (await blocked(c, "codeIp", clientIp(c)));
}

export async function tooManyWrong(c: C, what = "codes"): Promise<string> {
  if (await codeSessionBlocked(c)) return `Too many wrong ${what} from this phone. Wait a few minutes, or ask the organizer.`;
  return `Too many wrong ${what} on this WiFi. Check your slip and try again in a few minutes, or ask the organizer.`;
}

export async function noteWrongCode(c: C, pollId: number) {
  await hit(c, "codeSession", sessionKey(c));
  await hit(c, "codeIp", clientIp(c));
  if (pollId) await run(c, "UPDATE poll SET wrong_codes = wrong_codes + 1 WHERE id = ?", pollId);
}

export async function loginBlocked(c: C): Promise<boolean> {
  return (await blocked(c, "loginSession", sessionKey(c))) || (await blocked(c, "loginIp", clientIp(c)));
}
export async function noteWrongLogin(c: C) {
  await hit(c, "loginSession", sessionKey(c));
  await hit(c, "loginIp", clientIp(c));
}
export async function clearLockouts(c: C, pollId: number) {
  await run(c, "DELETE FROM hit");
  await run(c, "UPDATE poll SET wrong_codes = 0 WHERE id = ?", pollId);
}

// ── Room PIN ─────────────────────────────────────────────────────────────────
export function newPin(): string {
  return String(randBelow(10000)).padStart(4, "0");
}

export function pinOk(c: C, poll: Poll): boolean {
  if (!poll.require_pin) return true;
  return !!poll.room_pin && sess(c).pins?.[poll.id] === poll.room_pin;
}

export function acceptPin(c: C, poll: Poll, pin: string) {
  const s = touch(c);
  s.pins = { ...(s.pins ?? {}), [poll.id]: pin };
}

// ── Scan the screen ──────────────────────────────────────────────────────────
// The QR on the voting screen changes every SCAN_STEP seconds. Scanning a fresh
// one marks this browser as in the room for this opening of the poll, then sends
// it to the plain ballot link. A copied link carries nothing, and a photo of the
// screen stops working within about a minute.
export const SCAN_STEP = 20;
export const SCAN_STEPS = 3;   // a QR works for the step it was shown in and the next two

async function scanSig(c: C, poll: Poll, step: number): Promise<string> {
  return (await hmacHex(c.get("secret"), `${poll.id}:${poll.room_key}:${step}`)).slice(0, 12);
}

export async function scanToken(c: C, poll: Poll, nowMs = c.get("now")): Promise<string> {
  const step = Math.floor(nowMs / 1000 / SCAN_STEP);
  return `${step}-${await scanSig(c, poll, step)}`;
}

export async function scanTokenValid(c: C, poll: Poll, token: string, nowMs = c.get("now")): Promise<boolean> {
  if (!poll.room_key) return false;
  const m = /^(\d{1,12})-([0-9a-f]{12})$/.exec(token ?? "");
  if (!m) return false;
  const step = Number(m[1]), nowStep = Math.floor(nowMs / 1000 / SCAN_STEP);
  const age = nowStep - step;
  return age >= 0 && age < SCAN_STEPS && safeEqual(m[2], await scanSig(c, poll, step));
}

export function scanOk(c: C, poll: Poll): boolean {
  if (!poll.require_scan) return true;
  const mark = sess(c).rooms?.[poll.id];
  return !!poll.room_key && Array.isArray(mark) && mark[0] === poll.room_key;
}

export function scanNonce(c: C, poll: Poll): string | null {
  const mark = sess(c).rooms?.[poll.id];
  return Array.isArray(mark) && mark.length > 1 ? mark[1] : null;
}

/** A fresh scan of QR `via` (its step number), or "door": in the room, with a new
 *  nonce, so in Open mode this browser sends at most one ballot. The nonce starts
 *  with `via`, so the admin can see how many ballots came from one QR. */
export function markInRoom(c: C, poll: Poll, via: string) {
  const s = touch(c);
  s.rooms = { ...(s.rooms ?? {}), [poll.id]: [poll.room_key!, `${via}.${randomHex(8)}`] };
}

export function doorCodeLive(poll: Poll, now = Date.now()): string {
  return poll.door_code && poll.door_expires && poll.door_expires > now ? poll.door_code : "";
}

/** Single use: the first voter to type it gets in, and it's gone. */
export async function useDoorCode(c: C, poll: Poll, typed: string): Promise<boolean> {
  if (!typed) return false;
  const r = await run(c, "UPDATE poll SET door_code = NULL, door_expires = NULL WHERE id = ? AND door_code = ? AND door_expires > ?",
    poll.id, typed, c.get("now"));
  return r.meta.changes === 1;
}

export function roomOk(c: C, poll: Poll): boolean {
  return pinOk(c, poll) && scanOk(c, poll);
}

// ── Receipts: what this phone sent, shown on the thank-you page ──────────────
export function rememberReceipt(c: C, pollId: number, code: string, picks: number[]) {
  const s = touch(c);
  const mine = [...(s.receipts?.[pollId] ?? []), { code, at: c.get("now"), picks }].slice(-5);
  // Keep the cookie small: receipts for at most 6 polls.
  const all: Record<string, typeof mine> = { ...(s.receipts ?? {}), [pollId]: mine };
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - 6))) delete all[k];
  s.receipts = all;
}

export function receiptFor(c: C, pollId: number, code?: string | null) {
  let mine = sess(c).receipts?.[pollId] ?? [];
  if (code) mine = mine.filter((r) => r.code === code);
  return mine.length ? mine[mine.length - 1] : null;
}
