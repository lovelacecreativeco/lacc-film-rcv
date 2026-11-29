// Branding set from the admin page. It sits on top of the brand folder (BRAND in wrangler.jsonc):
// only the settings an organizer changed are stored, in D1, so "Reset" brings the folder back.
import type { Brand, BrandConfig } from "./brand";

export const OVERRIDES_KEY = "brand_overrides";
export const LOGO_KEY = "brand_logo";
export const LOGO_MAX_BYTES = 256 * 1024;

export const TEXT_FIELDS = [
  ["name", "Name", 80], ["org", "Organization line", 120], ["tagline", "Tagline", 60],
  ["orgUrl", "Footer link address", 300], ["orgLinkLabel", "Footer link text", 80], ["timeZone", "Time zone", 64],
] as const;
export const COLOR_FIELDS = [
  ["bg", "Page background", "--bg"], ["surface", "Cards", "--surface"], ["surface2", "Quiet fills", "--surface2"],
  ["border", "Lines", "--border"], ["text", "Text", "--text"], ["muted", "Secondary text", "--muted"],
  ["control", "Inactive marks", "--control"], ["accent", "Main color", "--accent"], ["accentHi", "Main color, hover", "--accent-hi"],
  ["onAccent", "Text on main color", "--on-accent"], ["accent2", "Second color", "--accent2"], ["accent2Hi", "Second color as text", "--accent2-hi"],
  ["success", "Open / success", "--success"], ["error", "Closed / error", "--error"], ["rec", "Voting-is-open dot", "--rec"],
] as const;
export const WORD_FIELDS = ["entry", "entries", "Entry", "Entries", "voter", "voters", "organizer", "creator", "category", "tags", "detail1", "detail2"] as const;
export const COPY_FIELDS = [
  ["openKicker", "Line above the poll title"], ["thanksKicker", "Small line on the thank-you page"],
  ["thanksTitle", "Thank-you headline"], ["footer", "Footer text"],
] as const;
export const RADII = ["0px", "4px", "8px", "12px", "16px"] as const;
export const BUTTON_RADII = ["0px", "4px", "8px", "999px"] as const;

type Colors = BrandConfig["colors"];
export interface BrandOverrides {
  name?: string; org?: string; tagline?: string; orgUrl?: string; orgLinkLabel?: string; timeZone?: string;
  scheme?: "light" | "dark"; radius?: string; buttonRadius?: string; grain?: boolean;
  colors?: Partial<Colors>; words?: Partial<BrandConfig["words"]>; copy?: Partial<BrandConfig["copy"]>;
  fonts?: Partial<BrandConfig["fonts"]>; display?: Partial<BrandConfig["display"]>;
  logo?: { v: string; type: string };
}

export function parseOverrides(raw: string | null | undefined): BrandOverrides {
  if (!raw) return {};
  try { const o = JSON.parse(raw); return o && typeof o === "object" && !Array.isArray(o) ? o : {}; } catch { return {}; }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The brand folder with the admin's changes laid over it. */
export function applyOverrides(brand: Brand, o: BrandOverrides): Brand {
  if (!Object.keys(o).length) return brand;
  const cfg = { ...brand.config } as unknown as Record<string, unknown>;
  const { logo, ...rest } = o;
  for (const [k, v] of Object.entries(rest)) {
    const d = cfg[k];
    cfg[k] = d && typeof d === "object" && !Array.isArray(d) && v && typeof v === "object" ? { ...(d as object), ...(v as object) } : v;
  }
  const config = cfg as unknown as BrandConfig;
  const logoUrl = logo ? `/brand/logo?v=${encodeURIComponent(logo.v)}` : undefined;
  return {
    ...brand, config,
    logo: logoUrl ? `<img class="brand-logo" src="${logoUrl}" alt="${esc(config.name)}">` : brand.logo,
    logoUrl, custom: true,
  };
}

/** What kind of image the bytes are, by their first bytes, not by the name or the browser's word. */
export function sniffImage(bytes: Uint8Array): string | null {
  const b = bytes;
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "image/webp";
  const head = new TextDecoder().decode(b.slice(0, 1024)).replace(/^﻿/, "").trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(head)) return "image/svg+xml";
  return null;
}

const HEX = /^#[0-9a-f]{6}$/i;
const okZone = (z: string) => { try { new Intl.DateTimeFormat("en-US", { timeZone: z }); return true; } catch { return false; } };

/** Read the branding form against the folder brand. Only what differs from the folder is kept. */
export function readBrandForm(form: Record<string, string>, base: BrandConfig): { o: BrandOverrides; problems: string[] } {
  const o: BrandOverrides = {};
  const problems: string[] = [];
  const val = (k: string) => (form[k] ?? "").replace(/[\u0000-\u001f]/g, "").trim();
  for (const [k, label, max] of TEXT_FIELDS) {
    if (!(k in form)) continue;
    let v = val(k).slice(0, max);
    if (k === "orgUrl" && v && !/^https?:\/\/[^\s"<>]+$/i.test(v)) { problems.push(`${label} must start with https://`); continue; }
    if (k === "timeZone" && v && !okZone(v)) { problems.push(`"${v}" is not a time zone name. Try one like America/Los_Angeles.`); continue; }
    if (k === "name" && !v) v = base.name;
    if (v !== ((base as unknown as Record<string, unknown>)[k] ?? "")) (o as Record<string, unknown>)[k] = v;
  }
  if (form.scheme === "light" || form.scheme === "dark") { if (form.scheme !== base.scheme) o.scheme = form.scheme; }
  if ((RADII as readonly string[]).includes(form.radius) && form.radius !== base.radius) o.radius = form.radius;
  if ((BUTTON_RADII as readonly string[]).includes(form.buttonRadius) && form.buttonRadius !== (base.buttonRadius ?? "999px")) o.buttonRadius = form.buttonRadius;
  if (form.grain === "1" || form.grain === "0") { const g = form.grain === "1"; if (g !== base.grain) o.grain = g; }
  if (form.uppercase === "1" || form.uppercase === "0") { const u = form.uppercase === "1"; if (u !== base.display.uppercase) o.display = { uppercase: u }; }
  const colors: Partial<Colors> = {};
  for (const [k, label] of COLOR_FIELDS) {
    const v = val(`c_${k}`).toLowerCase();
    if (!v) continue;
    if (!HEX.test(v)) { problems.push(`${label} must be a color like #1a2b3c.`); continue; }
    if (v !== base.colors[k].toLowerCase()) colors[k] = v;
  }
  if (Object.keys(colors).length) o.colors = colors;
  const fonts: Partial<BrandConfig["fonts"]> = {};
  for (const k of ["display", "body"] as const) {
    const v = val(`f_${k}`).replace(/[<>{};]/g, "").slice(0, 200);
    if (v && v !== base.fonts[k]) fonts[k] = v;
  }
  const css = val("f_css");
  if ("f_css" in form) {
    if (css && !/^https:\/\/[^\s"<>]+$/i.test(css)) problems.push("The web font address must start with https://");
    else if (css !== base.fonts.css) fonts.css = css;
  }
  if (Object.keys(fonts).length) o.fonts = fonts;
  const words: Partial<BrandConfig["words"]> = {};
  for (const k of WORD_FIELDS) {
    const v = val(`w_${k}`).slice(0, 40);
    if (v && v !== base.words[k]) words[k] = v;
  }
  if (Object.keys(words).length) o.words = words;
  const copy: Partial<BrandConfig["copy"]> = {};
  for (const [k] of COPY_FIELDS) {
    if (!(`k_${k}` in form)) continue;
    const v = val(`k_${k}`).slice(0, 200);
    if (v !== base.copy[k]) copy[k] = v;
  }
  if (Object.keys(copy).length) o.copy = copy;
  return { o, problems };
}

// WCAG contrast, so the page can warn about a pair that is hard to read.
function lum(hex: string): number {
  const ch = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
export function contrast(a: string, b: string): number {
  if (!HEX.test(a) || !HEX.test(b)) return 21;
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}
export function contrastWarnings(c: Colors): string[] {
  const pairs: [keyof Colors, keyof Colors, string][] = [
    ["text", "bg", "Text on the page background"], ["muted", "surface", "Secondary text on cards"],
    ["onAccent", "accent", "Text on the main color"], ["accent2Hi", "surface", "Second color as text on cards"],
    ["success", "surface", "Open / success on cards"], ["error", "surface", "Closed / error on cards"],
  ];
  return pairs.filter(([f, b]) => contrast(c[f], c[b]) < 4.5)
    .map(([f, b, label]) => `${label} is hard to read (contrast ${contrast(c[f], c[b]).toFixed(1)}:1, aim for 4.5:1).`);
}
