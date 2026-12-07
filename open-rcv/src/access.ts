// Per-person sign-in through Cloudflare Access (Zero Trust).
//
// Cloudflare Access sits in front of /admin and handles the login (school Google or Microsoft
// account, or a one-time code by email). It then sends a signed token with every request: the
// Cf-Access-Jwt-Assertion header, and the CF_Authorization cookie. This file checks that token's
// signature against the team's public keys, plus its audience, issuer and expiry, and returns the
// email inside. A token that fails any check counts as not signed in.
import { b64urlDecode } from "./crypto";
import type { Bindings, C } from "./ctx";

interface Jwk extends JsonWebKey { kid?: string }
interface Claims { aud?: string | string[]; iss?: string; exp?: number; nbf?: number; email?: string; sub?: string }

const CERTS_TTL_MS = 60 * 60 * 1000;
let certs: { team: string; at: number; keys: Map<string, CryptoKey> } | null = null;

/** "lacc.cloudflareaccess.com" from "https://lacc.cloudflareaccess.com/" or "lacc". */
export function teamDomain(env: Bindings): string {
  let t = (env.ACCESS_TEAM_DOMAIN ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (t && !t.includes(".")) t += ".cloudflareaccess.com";
  return t;
}

export function accessConfigured(env: Bindings): boolean {
  return !!teamDomain(env) && !!(env.ACCESS_AUD ?? "").trim();
}

/** Lower-case emails from SUPER_ADMINS (commas, spaces or new lines between them). */
export function superAdmins(env: Bindings): Set<string> {
  return new Set((env.SUPER_ADMINS ?? "").split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean));
}

async function teamKeys(team: string, forceRefresh = false): Promise<Map<string, CryptoKey>> {
  if (!forceRefresh && certs && certs.team === team && Date.now() - certs.at < CERTS_TTL_MS) return certs.keys;
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs: HTTP ${res.status}`);
  const body = (await res.json()) as { keys?: Jwk[] };
  const keys = new Map<string, CryptoKey>();
  for (const k of body.keys ?? []) {
    if (k.kty !== "RSA" || !k.kid) continue;
    keys.set(k.kid, await crypto.subtle.importKey("jwk", k, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
  }
  certs = { team, at: Date.now(), keys };
  return keys;
}

const dec = new TextDecoder();
function part<T>(s: string): T | null {
  const b = b64urlDecode(s);
  if (!b) return null;
  try { return JSON.parse(dec.decode(b)) as T; } catch { return null; }
}

/** The email in a valid Access token, or null. */
export async function verifyAccessJwt(env: Bindings, token: string, now = Date.now()): Promise<string | null> {
  const team = teamDomain(env), aud = (env.ACCESS_AUD ?? "").trim();
  if (!team || !aud) return null;
  const pieces = token.split(".");
  if (pieces.length !== 3) return null;
  const header = part<{ alg?: string; kid?: string }>(pieces[0]);
  const claims = part<Claims>(pieces[1]);
  const sig = b64urlDecode(pieces[2]);
  if (!header || !claims || !sig || header.alg !== "RS256" || !header.kid) return null;

  let keys = await teamKeys(team);
  // Cloudflare rotates its keys; one fresh fetch when the token names a key we haven't seen.
  if (!keys.has(header.kid)) keys = await teamKeys(team, true);
  const key = keys.get(header.kid);
  if (!key) return null;
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, new TextEncoder().encode(`${pieces[0]}.${pieces[1]}`));
  if (!ok) return null;

  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!auds.includes(aud)) return null;
  if (claims.iss !== `https://${team}`) return null;
  const t = Math.floor(now / 1000);
  if (typeof claims.exp !== "number" || claims.exp < t) return null;
  if (typeof claims.nbf === "number" && claims.nbf > t + 60) return null;
  const email = (claims.email ?? "").trim().toLowerCase();
  return email && email.includes("@") ? email : null;
}

/** The signed-in person's email from Access, or null. Checked once per request. */
export async function accessEmail(c: C): Promise<string | null> {
  if (!accessConfigured(c.env)) return null;
  const tok = c.req.header("cf-access-jwt-assertion") ?? cookie(c.req.header("cookie") ?? "", "CF_Authorization");
  if (!tok) return null;
  try {
    return await verifyAccessJwt(c.env, tok);
  } catch (err) {
    console.error("Access token check failed:", err);
    return null;
  }
}

function cookie(header: string, name: string): string | null {
  for (const p of header.split(";")) {
    const i = p.indexOf("=");
    if (i > 0 && p.slice(0, i).trim() === name) return p.slice(i + 1).trim();
  }
  return null;
}

/** Test hook: forget the cached keys. */
export function resetAccessCache() { certs = null; }
