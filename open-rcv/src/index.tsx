// OpenRCV: ranked-choice voting on Cloudflare Workers + D1.
import { Hono } from "hono";
import { csrfOk, sessionMiddleware, type Env, type Form } from "./ctx";
import { voter } from "./routes/voter";
import { admin, screen } from "./routes/admin";
import { errorPage } from "./views/layout";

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
app.get("/favicon.svg", (c) => c.body(c.get("brand").logo.trim(), 200, { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=3600" }));
app.get("/favicon.ico", (c) => c.redirect("/favicon.svg", 301));
app.route("/admin", admin);
app.route("/", screen);

app.notFound((c) => errorPage(c, "Page not found", "Check the link on your slip, or ask the organizer for the voting link."));
app.onError((err, c) => {
  console.error(err);
  return errorPage(c, "Something went wrong", "Reload the page. If it keeps happening, tell the organizer.", 500);
});

export default app;
