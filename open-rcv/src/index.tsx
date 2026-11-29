// OpenRCV: ranked-choice voting on Cloudflare Workers + D1.
import { Hono } from "hono";
import { csrfOk, sessionMiddleware, type Env, type Form } from "./ctx";
import { voter } from "./routes/voter";
import { admin, screen } from "./routes/admin";
import { errorPage } from "./views/layout";
import { LOGO_KEY, OVERRIDES_KEY, parseOverrides } from "./brand-ui";

const app = new Hono<Env>({ strict: false });

app.use("*", sessionMiddleware);

// Every POST: read the form once, then check the CSRF token.
app.use("*", async (c, next) => {
  if (c.req.method !== "POST") return next();
  const body = await c.req.parseBody({ all: true }).catch(() => ({}));
  const form: Form = {} as Form;
  const files: Record<string, File> = {};
  const multi: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(body)) {
    const vals = Array.isArray(v) ? v : [v];
    multi[k] = vals.filter((x): x is string => typeof x === "string");
    const last = vals[vals.length - 1];
    if (typeof last === "string") form[k] = last;
    else if (last instanceof File) files[k] = last;
  }
  form._files = files;
  form._all = multi;
  c.set("form", form);
  if (!(await csrfOk(c, form))) {
    return errorPage(c, "That didn't go through", "The page was open too long or cookies are blocked. Go back, reload the page and try again.", 400);
  }
  return next();
});

// Security headers on every page.
app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "same-origin");
  if (!c.req.path.startsWith("/screen/")) c.header("X-Frame-Options", "DENY");
});

app.route("/", voter);
// The brand's logo is the tab icon too.
app.get("/favicon.svg", (c) => {
  const b = c.get("brand");
  if (b.logoUrl) return c.redirect(b.logoUrl, 302);
  return c.body(b.logo.trim(), 200, { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=3600" });
});
// A logo uploaded on the Branding page. Shown only through <img>, and sandboxed here, so an SVG can't run script.
app.get("/brand/logo", async (c) => {
  const row = await c.env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(LOGO_KEY).first<{ value: string }>();
  const o = parseOverrides((await c.env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(OVERRIDES_KEY).first<{ value: string }>())?.value);
  if (!row || !o.logo) return c.notFound();
  const bytes = Uint8Array.from(atob(row.value), (ch) => ch.charCodeAt(0));
  return c.body(bytes, 200, {
    "Content-Type": o.logo.type,
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
    "Cache-Control": c.req.query("v") === o.logo.v ? "public, max-age=31536000, immutable" : "no-cache",
  });
});
app.get("/favicon.ico", (c) => c.redirect("/favicon.svg", 301));
app.route("/admin", admin);
app.route("/", screen);

app.notFound((c) => errorPage(c, "Page not found", "Check the link on your slip, or ask the organizer for the voting link."));
app.onError((err, c) => {
  console.error(err);
  return errorPage(c, "Something went wrong", "Reload the page. If it keeps happening, tell the organizer.", 500);
});

export default app;
