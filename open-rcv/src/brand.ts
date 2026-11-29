import { brands } from "../brands";

export interface BrandConfig {
  name: string;
  org: string;
  orgUrl: string;
  orgLinkLabel: string;
  tagline: string;
  scheme: "light" | "dark";
  colors: Record<"bg" | "surface" | "surface2" | "border" | "text" | "muted" | "control" | "accent" | "accentHi" |
    "onAccent" | "accent2" | "accent2Hi" | "success" | "error" | "rec", string>;
  fonts: { css: string; display: string; body: string; mono: string };
  display: { uppercase: boolean; weight: number; tracking: string };
  radius: string;
  grain: boolean;
  words: Record<"entry" | "entries" | "Entry" | "Entries" | "voter" | "voters" | "organizer" |
    "creator" | "category" | "tags" | "detail1" | "detail2", string>;
  copy: { openKicker: string; thanksKicker: string; thanksTitle: string; footer: string };
  categories: Record<string, { label: string; color: string }>;
  /** Example rows for the CSV template. */
  sampleEntries?: Partial<Record<"title" | "creator" | "tags" | "category" | "detail1" | "detail2", string>>[];
  /** IANA time zone for times on receipts and admin pages, e.g. "Europe/London". */
  timeZone?: string;
  /** Corner radius of buttons, badges and chips ("999px" = pills, "0px" = square). */
  buttonRadius?: string;
}

export interface Brand {
  key: string;
  missing?: string; // the BRAND value asked for, when no such brand exists
  config: BrandConfig;
  logo: string;
  css: string;
  /** Set when the organizer uploaded a logo on the Branding page. */
  logoUrl?: string;
  /** True when Branding-page changes are laid over the folder. */
  custom?: boolean;
}

/** Fill anything a brand leaves out from the default brand, one level deep (colors, fonts,
 *  words...), so a missing key shows the default value instead of breaking every page. */
export function withDefaults(cfg: unknown): BrandConfig {
  const base = brands.open.config as unknown as Record<string, unknown>;
  const mine = (cfg ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(mine)) {
    const d = base[k];
    out[k] = d && typeof d === "object" && !Array.isArray(d) && v && typeof v === "object" && !Array.isArray(v)
      ? { ...(d as object), ...(v as object) } : v;
  }
  return out as unknown as BrandConfig;
}

export function getBrand(key: string | undefined): Brand {
  const k = (key || "open") as keyof typeof brands;
  const b = brands[k] ?? brands.open;
  const missing = key && !brands[k] ? key : undefined;
  if (missing) console.error(`BRAND "${missing}" is not in brands/index.ts. Showing the "open" brand.`);
  return { key: brands[k] ? k : "open", config: withDefaults(b.config), logo: b.logo, css: b.css, missing };
}

const GRAIN = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 .05 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")";

/** The brand as CSS custom properties. Every shared style reads these, nothing else. */
export function brandTokens(b: BrandConfig): string {
  const c = b.colors;
  const safe = (v: string) => String(v).replace(/[<>{};]/g, "");
  return `:root{--bg:${safe(c.bg)};--surface:${safe(c.surface)};--surface2:${safe(c.surface2)};--border:${safe(c.border)};` +
    `--text:${safe(c.text)};--muted:${safe(c.muted)};--control:${safe(c.control)};--accent:${safe(c.accent)};` +
    `--accent-hi:${safe(c.accentHi)};--on-accent:${safe(c.onAccent)};--accent2:${safe(c.accent2)};--accent2-hi:${safe(c.accent2Hi)};` +
    `--success:${safe(c.success)};--error:${safe(c.error)};--rec:${safe(c.rec)};--radius:${safe(b.radius)};--pill:${safe(b.buttonRadius ?? "999px")};` +
    `--display:${safe(b.fonts.display)};--body:${safe(b.fonts.body)};--mono:${safe(b.fonts.mono)};` +
    `--display-case:${b.display.uppercase ? "uppercase" : "none"};--display-weight:${Number(b.display.weight) || 800};` +
    `--display-tracking:${safe(b.display.tracking)};--grain:${b.grain ? GRAIN : "none"};color-scheme:${b.scheme === "light" ? "light" : "dark"}}`;
}

/** A category's label and color. Unknown categories get a stable color from a hash of the name. */
export function categoryStyle(b: BrandConfig, raw: string): { label: string; color: string } | null {
  if (!raw) return null;
  const key = raw.toUpperCase().replace(/[\s-]/g, "");
  const known = b.categories[key];
  if (known) return known;
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { label: raw, color: `hsl(${h % 360} 55% ${b.scheme === "light" ? "38%" : "62%"})` };
}

/** "a film", "an entry". */
export const article = (w: string) => (/^[aeiou]/i.test(w) ? "an " : "a ") + w;
