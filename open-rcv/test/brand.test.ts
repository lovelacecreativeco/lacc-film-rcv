// The Branding page: change the look from admin, no code and no redeploy.
import { describe, it, expect, beforeEach } from "vitest";
import { Browser, DB, adminBrowser, follow } from "./helpers";
import { contrast, readBrandForm, sniffImage } from "../src/brand-ui";
import { getBrand } from "../src/brand";

beforeEach(async () => {
  await DB.batch(["hit", "settings"].map((t) => DB.prepare(`DELETE FROM ${t}`)));
});

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script><rect width="10" height="10"/></svg>`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);

async function postMultipart(b: Browser, path: string, fields: Record<string, string>, file?: { name: string; bytes: Uint8Array | string; type: string }) {
  const token = await b.csrf("/admin/brand");
  const fd = new FormData();
  fd.set("csrf_token", token);
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  if (file) fd.set("logo_file", new File([file.bytes], file.name, { type: file.type }));
  const res = await b.req(path, { method: "POST", body: fd });
  return { status: res.status, location: res.headers.get("location"), text: await res.text() };
}

describe("branding page", () => {
  it("needs the admin login", async () => {
    const r = await new Browser().get("/admin/brand");
    expect(r.status).toBe(302);
    expect(r.location).toContain("/admin/login");
    const p = await new Browser().post("/admin/brand", { name: "Hacked" }, "/admin/login");
    expect(p.status).toBe(302);
    expect((await new Browser().get("/")).text).not.toContain("Hacked");
  });

  it("renames, recolors and rewords every page at once, and reset brings the folder back", async () => {
    const b = await adminBrowser();
    const r = await b.post("/admin/brand", { name: "Riverside Film Club", c_accent: "#ff5500", w_entry: "film", w_entries: "films" }, "/admin/brand");
    expect(r.status).toBe(302);
    const home = await new Browser("10.0.0.9").get("/");
    expect(home.text).toContain("Riverside Film Club");
    expect(home.text).toContain("--accent:#ff5500");
    const row = await DB.prepare("SELECT value FROM settings WHERE key = 'brand_overrides'").first<{ value: string }>();
    // only what changed is stored
    expect(JSON.parse(row!.value)).toEqual({ name: "Riverside Film Club", colors: { accent: "#ff5500" }, words: { entry: "film", entries: "films" } });
    await b.post("/admin/brand/reset", {}, "/admin/brand");
    const after = await new Browser("10.0.0.9").get("/");
    expect(after.text).not.toContain("Riverside Film Club");
    expect(after.text).toContain(`--accent:${getBrand("open").config.colors.accent}`);
  });

  it("keeps the good fields and names the bad ones", async () => {
    const b = await adminBrowser();
    await b.post("/admin/brand", { name: "Good name", c_text: "red", orgUrl: "javascript:alert(1)", timeZone: "Mars/Olympus" }, "/admin/brand");
    const page = await follow(b, "/admin/brand");
    expect(page.text).toContain("Not saved: Text must be a color");
    expect(page.text).toContain("Footer link address must start with https://");
    expect(page.text).toContain("is not a time zone name");
    expect((await new Browser("10.0.0.9").get("/")).text).toContain("Good name");
    expect((await new Browser("10.0.0.9").get("/")).text).not.toContain("javascript:alert");
  });

  it("warns when a color pair is hard to read", async () => {
    const b = await adminBrowser();
    await b.post("/admin/brand", { c_text: "#222222", c_bg: "#111111" }, "/admin/brand");
    const page = await follow(b, "/admin/brand");
    expect(page.text).toContain("Text on the page background is hard to read");
  });

  it("uploads a logo that shows everywhere through <img>, sandboxed so an SVG can't run script", async () => {
    const b = await adminBrowser();
    const up = await postMultipart(b, "/admin/brand", { name: "Logo Club" }, { name: "logo.svg", bytes: SVG, type: "image/svg+xml" });
    expect(up.status).toBe(302);
    const home = await new Browser("10.0.0.9").get("/");
    const m = /<img class="brand-logo" src="(\/brand\/logo\?v=[0-9a-f]+)" alt="Logo Club">/.exec(home.text);
    expect(m).not.toBeNull();
    expect(home.text).not.toContain("<script>alert(1)");
    const logo = await new Browser("10.0.0.9").req(m![1]);
    expect(logo.status).toBe(200);
    expect(logo.headers.get("content-type")).toBe("image/svg+xml");
    expect(logo.headers.get("content-security-policy")).toContain("sandbox");
    expect(logo.headers.get("content-security-policy")).toContain("default-src 'none'");
    // the tab icon follows it
    const fav = await new Browser("10.0.0.9").req("/favicon.svg");
    expect(fav.status).toBe(302);
    expect(fav.headers.get("location")).toBe(m![1]);
    // saving other fields keeps the logo; remove takes it away
    await postMultipart(b, "/admin/brand", { name: "Logo Club 2" });
    expect((await new Browser("10.0.0.9").get("/")).text).toContain(m![1]);
    await postMultipart(b, "/admin/brand", { name: "Logo Club 2", logo_remove: "1" });
    expect((await new Browser("10.0.0.9").get("/")).text).not.toContain("/brand/logo");
    expect((await new Browser("10.0.0.9").req("/brand/logo")).status).toBe(404);
  });

  it("refuses a file that isn't an image, whatever its name says, and one over the size limit", async () => {
    const b = await adminBrowser();
    await postMultipart(b, "/admin/brand", {}, { name: "logo.png", bytes: "<html><script>x</script></html>", type: "image/png" });
    let page = await follow(b, "/admin/brand");
    expect(page.text).toContain("isn&#39;t an SVG, PNG, JPG or WebP");
    await postMultipart(b, "/admin/brand", {}, { name: "big.png", bytes: new Uint8Array(300 * 1024).fill(0x89), type: "image/png" });
    page = await follow(b, "/admin/brand");
    expect(page.text).toContain("The limit is 256 KB");
    expect(await DB.prepare("SELECT 1 FROM settings WHERE key = 'brand_logo'").first()).toBeNull();
  });
});

describe("branding helpers", () => {
  it("knows images by their bytes", () => {
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImage(new TextEncoder().encode(`<?xml version="1.0"?>\n<!-- made in a tool -->\n<svg viewBox="0 0 1 1"></svg>`))).toBe("image/svg+xml");
    expect(sniffImage(new TextEncoder().encode("<html><svg></svg></html>"))).toBeNull();
  });
  it("stores nothing when nothing changed", () => {
    const base = getBrand("open").config;
    const form: Record<string, string> = { name: base.name, org: base.org, tagline: base.tagline, scheme: base.scheme, radius: base.radius, c_accent: base.colors.accent.toUpperCase() };
    expect(readBrandForm(form, base)).toEqual({ o: {}, problems: [] });
  });
  it("measures contrast like WCAG", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 0);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 1);
  });
});
