import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";

export const DB = (env as any).DB as D1Database;
export const BASE = "https://vote.example.edu";

/** A browser: keeps cookies, does not follow redirects. */
export class Browser {
  jar = new Map<string, string>();
  /** Headers sent with every request, e.g. the Cf-Access-Jwt-Assertion Cloudflare Access adds. */
  extra: Record<string, string> = {};
  ip: string;
  constructor(ip = "10.0.0.1") { this.ip = ip; }

  async req(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (this.jar.size) headers.set("cookie", [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "));
    headers.set("cf-connecting-ip", this.ip);
    for (const [k, v] of Object.entries(this.extra)) headers.set(k, v);
    const res = await SELF.fetch(BASE + path, { ...init, headers, redirect: "manual" });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(";");
      const i = pair.indexOf("=");
      const k = pair.slice(0, i), v = pair.slice(i + 1);
      if (/max-age=0/i.test(sc) || v === "") this.jar.delete(k); else this.jar.set(k, v);
    }
    return res;
  }
  async get(path: string) {
    const res = await this.req(path);
    return { res, status: res.status, text: await res.text(), location: res.headers.get("location") };
  }
  async csrf(path = "/"): Promise<string> {
    const { text } = await this.get(path);
    const m = /name="csrf_token" value="([^"]+)"/.exec(text);
    if (m) return m[1];
    // no form on that page: any admin or ballot page will mint one
    const t = await this.get("/admin/login");
    return /name="csrf_token" value="([^"]+)"/.exec(t.text)![1];
  }
  async post(path: string, data: Record<string, string | string[]>, csrfFrom?: string) {
    const body = new URLSearchParams();
    const token = data.csrf_token ?? (await this.csrf(csrfFrom ?? path));
    body.set("csrf_token", token as string);
    for (const [k, v] of Object.entries(data)) {
      if (k === "csrf_token") continue;
      for (const x of Array.isArray(v) ? v : [v]) body.append(k, x);
    }
    const res = await this.req(path, { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded" } });
    return { res, status: res.status, text: await res.text(), location: res.headers.get("location") };
  }
}

let seq = 0;
export async function makePoll(opts: Partial<Record<string, unknown>> = {}) {
  const o = { name: `Poll ${++seq}`, is_open: 1, require_code: 0, require_pin: 0, require_scan: 0, shuffle: 0, top_n: 3, book_id: null, room_key: "k" + seq, room_pin: null, ...opts };
  const r = await DB.prepare(
    "INSERT INTO poll (name, is_open, require_code, require_pin, require_scan, shuffle, top_n, book_id, room_key, room_pin, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING id",
  ).bind(o.name, o.is_open, o.require_code, o.require_pin, o.require_scan, o.shuffle, o.top_n, o.book_id, o.room_key, o.room_pin, Date.now()).first<{ id: number }>();
  return r!.id;
}

export async function addEntries(pollId: number, titles: string[]) {
  const ids: number[] = [];
  for (const [i, t] of titles.entries()) {
    const r = await DB.prepare("INSERT INTO entry (poll_id, title, creator, sort_order, created_at) VALUES (?,?,?,?,?) RETURNING id")
      .bind(pollId, t, `Maker ${t}`, i, Date.now()).first<{ id: number }>();
    ids.push(r!.id);
  }
  return ids;
}

export async function makeBook(codes: string[]) {
  const b = await DB.prepare("INSERT INTO code_book (name, created_at) VALUES ('Book', ?) RETURNING id").bind(Date.now()).first<{ id: number }>();
  for (const code of codes) await DB.prepare("INSERT INTO ballot_code (book_id, code, created_at) VALUES (?,?,?)").bind(b!.id, code, Date.now()).run();
  return b!.id;
}

export const ballots = async (pollId: number) =>
  (await DB.prepare("SELECT * FROM ballot WHERE poll_id = ? ORDER BY id").bind(pollId).all<any>()).results;

export const ADMIN_PW = "correct-horse-battery";
export const TEST_SECRET = "test-secret-key-0123456789abcdef";

/** A browser logged in to admin (asserts the login worked). */
export async function adminBrowser(ip = "10.0.0.1") {
  const b = new Browser(ip);
  const r = await b.post("/admin/login", { password: ADMIN_PW }, "/admin/login");
  if (r.status !== 302 || !r.location?.endsWith("/admin")) throw new Error(`admin login failed: ${r.status} ${r.location}`);
  return b;
}

/** Follow redirects from `path` (GET), keeping cookies. */
export async function follow(b: Browser, path: string, max = 5) {
  let r = await b.get(path);
  for (let i = 0; i < max && r.status >= 300 && r.status < 400 && r.location; i++) {
    const u = new URL(r.location, BASE);
    r = await b.get(u.pathname + u.search);
  }
  return r;
}
