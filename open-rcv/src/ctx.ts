// Per-request plumbing: environment types, the signed session cookie, flash
// messages, CSRF, and the session-signing secret.
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { getBrand, type Brand } from "./brand";
import { applyOverrides, OVERRIDES_KEY, parseOverrides } from "./brand-ui";
import { randomHex, randomToken, safeEqual, sign, unsign, UUID_RE, uuid } from "./crypto";

export interface Bindings {
  DB: D1Database;
  ASSETS: Fetcher;
  BRAND?: string;
  BRAND_PREVIEW?: string;
  OPEN_NETWORK_LIMIT?: string;
  DISPLAY_TZ?: string;
  PUBLIC_URL?: string;
  ADMIN_PASSWORD?: string;
  SECRET_KEY?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  SUPER_ADMINS?: string;
}

/** Who is using admin. Signed in through Cloudflare Access (an email), or with the admin password. */
export interface Who { email: string | null; superAdmin: boolean; via: "access" | "password" }

export interface Receipt { code: string; at: number; picks: number[] }

export interface Session {
  sid?: string;
  csrf?: string;
  dev?: string;
  admin?: boolean;
  pins?: Record<string, string>;
  rooms?: Record<string, [string, string]>;
  receipts?: Record<string, Receipt[]>;
  pending?: Record<string, string>;
  voters?: Record<string, string>;
  adminAt?: number;
  adminFp?: string;
  adminEpoch?: string;
  flash?: [string, string][];
}

export type Env = {
  Bindings: Bindings;
  Variables: { s: Session; dirty: boolean; secret: string; brand: Brand; folderBrand: Brand; now: number; form: Form; who: Who | null | undefined };
};
export type Form = Record<string, string> & { _files?: Record<string, File>; _all?: Record<string, string[]> };
export type C = Context<Env>;

const SESSION_COOKIE = "rcv_s";
const SESSION_SALT = "session";
export const ADMIN_SESSION_S = 12 * 3600;
const SESSION_MAX_S = 30 * 24 * 3600;

const KNOWN_DEFAULT_SECRETS = new Set(["", "change-me-in-production", "change-me-in-prod", "change-me-to-something-random", "dev", "secret"]);
const KNOWN_DEFAULT_PASSWORDS = new Set(["", "admin", "admin123", "password", "your-admin-password-here", "pick-a-long-password"]);

let cachedSecret: string | null = null;

/** SECRET_KEY when set and strong, otherwise one made on first run and kept in D1. */
async function sessionSecret(env: Bindings): Promise<string> {
  const s = env.SECRET_KEY ?? "";
  if (s.length >= 16 && !KNOWN_DEFAULT_SECRETS.has(s)) return s;
  if (cachedSecret) return cachedSecret;
  await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('secret_key', ?)").bind(randomHex(32)).run();
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'secret_key'").first<{ value: string }>();
  cachedSecret = row!.value;
  return cachedSecret;
}

/** Why admin can't be used yet, or null when ADMIN_PASSWORD is good. */
export function adminPasswordProblem(env: Bindings): string | null {
  const p = env.ADMIN_PASSWORD ?? "";
  if (KNOWN_DEFAULT_PASSWORDS.has(p)) return p ? "ADMIN_PASSWORD is a known default." : "ADMIN_PASSWORD is not set.";
  if (p.length < 10) return "ADMIN_PASSWORD is shorter than 10 characters.";
  return null;
}

export function isHttps(c: C): boolean {
  return new URL(c.req.url).protocol === "https:";
}

/** Brand preview: on your own computer (or with BRAND_PREVIEW=1), ?brand=<name> switches
 *  the look for this browser so you can compare brands. Off on a live site by default. */
export function brandPreviewOn(c: C): boolean {
  if (c.env.BRAND_PREVIEW === "1") return true;
  return ["localhost", "127.0.0.1"].includes(new URL(c.req.url).hostname);
}

function previewBrand(c: C): string | null {
  if (!brandPreviewOn(c)) return null;
  const q = c.req.query("brand");
  if (q && /^[a-z0-9_-]{1,32}$/.test(q)) {
    setCookie(c, "rcv_brand", q, { path: "/", sameSite: "Lax", httpOnly: true });
    return q;
  }
  return getCookie(c, "rcv_brand") ?? null;
}

export const sessionMiddleware: MiddlewareHandler<Env> = async (c, next) => {
  c.set("now", Date.now());
  // The folder brand, then the Branding page's changes on top (skipped while previewing another folder).
  const preview = previewBrand(c);
  const folder = getBrand(preview ?? c.env.BRAND);
  const sameBrand = !preview || preview === (c.env.BRAND || "open");
  const row = sameBrand ? await c.env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(OVERRIDES_KEY).first<{ value: string }>() : null;
  c.set("folderBrand", folder);
  c.set("brand", applyOverrides(folder, parseOverrides(row?.value)));
  const secret = await sessionSecret(c.env);
  c.set("secret", secret);
  const raw = getCookie(c, SESSION_COOKIE);
  const s = (raw && (await unsign<Session>(secret, SESSION_SALT, raw, SESSION_MAX_S))) || {};
  c.set("s", typeof s === "object" && s ? s : {});
  c.set("dirty", false);
  await next();
  if (c.get("dirty")) {
    const sess = c.get("s");
    const value = await sign(secret, SESSION_SALT, sess);
    setCookie(c, SESSION_COOKIE, value, {
      path: "/", httpOnly: true, sameSite: "Lax", secure: isHttps(c),
      ...(sess.admin ? { maxAge: ADMIN_SESSION_S } : {}),
    });
  }
};

export function sess(c: C): Session {
  return c.get("s");
}

export function touch(c: C): Session {
  c.set("dirty", true);
  return c.get("s");
}

export function clearSession(c: C) {
  c.set("s", {});
  c.set("dirty", true);
}

export function flash(c: C, msg: string, kind: "success" | "error" = "success") {
  const s = touch(c);
  s.flash = [...(s.flash ?? []), [kind, msg]].slice(-4) as [string, string][];
}

export function takeFlashes(c: C): [string, string][] {
  const s = sess(c);
  if (!s.flash?.length) return [];
  const out = s.flash;
  touch(c).flash = [];
  return out;
}

export function csrfToken(c: C): string {
  const s = sess(c);
  if (!s.csrf) touch(c).csrf = randomToken(24);
  return c.get("s").csrf!;
}

export async function csrfOk(c: C, form: Record<string, unknown>): Promise<boolean> {
  const sent = typeof form.csrf_token === "string" ? form.csrf_token : "";
  const mine = sess(c).csrf ?? "";
  return !!sent && !!mine && safeEqual(sent, mine);
}

export function sessionKey(c: C): string {
  const s = sess(c);
  if (!s.sid) touch(c).sid = randomToken(9);
  return c.get("s").sid!;
}

/** Random per-browser id. Links ballots sent from one phone, never to a person. */
export function deviceId(c: C): string {
  const tok = getCookie(c, "rcv_device") ?? "";
  if (UUID_RE.test(tok)) return tok;
  const s = sess(c);
  if (!s.dev || !UUID_RE.test(s.dev)) touch(c).dev = uuid();
  return c.get("s").dev!;
}

export function clientIp(c: C): string {
  return c.req.header("cf-connecting-ip") ?? c.req.header("x-real-ip") ?? "local";
}

/** The address voters use: PUBLIC_URL, or the one this request came in on. */
export function publicBase(c: C): string {
  const set = (c.env.PUBLIC_URL ?? "").trim();
  if (set) return set.replace(/\/+$/, "");
  return new URL(c.req.url).origin;
}

/** Slips printed from a LAN-IP or localhost address won't open on voters' phones. */
export function publicUrlWarning(c: C): string | null {
  if ((c.env.PUBLIC_URL ?? "").trim()) return null;
  const host = new URL(c.req.url).hostname;
  if (["localhost", "127.0.0.1", "0.0.0.0"].includes(host) || /^[\d.]+$/.test(host)) {
    return `You opened admin at ${new URL(c.req.url).host}, so slips and the voting-screen QR would point there and may not open on ` +
      "phones. Set PUBLIC_URL in wrangler.jsonc, or open admin at the public address before printing.";
  }
  return null;
}
