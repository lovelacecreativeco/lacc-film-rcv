import { raw } from "hono/html";
import type { Child } from "hono/jsx";
import { brandTokens } from "../brand";
import { brandPreviewOn, takeFlashes, type C } from "../ctx";
import { brands } from "../../brands";

/** JSON that is safe inside a <script> tag. */
export function jsonScript(id: string, value: unknown) {
  return raw(`<script type="application/json" id="${id}">${JSON.stringify(value).replace(/</g, "\\u003c")}</script>`);
}

export interface LayoutOpts {
  title: string;
  bodyClass?: string;
  head?: Child;
  scripts?: Child;
  chrome?: boolean; // header and footer; projector pages turn them off
}

export function Layout(c: C, opts: LayoutOpts, children: Child) {
  const brand = c.get("brand");
  const b = brand.config;
  const flashes = takeFlashes(c);
  const chrome = opts.chrome !== false;
  return (
    <html lang="en">
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>{opts.title}</title>
        {b.fonts.css ? (
          <>
            {b.fonts.css.startsWith("https://fonts.googleapis.com/") ? (
              <>
                <link rel="preconnect" href="https://fonts.googleapis.com" />
                <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="" />
              </>
            ) : null}
            <link href={b.fonts.css} rel="stylesheet" />
          </>
        ) : null}
        <meta name="theme-color" content={b.colors.bg} />
        {brand.logoUrl ? <link rel="icon" href={brand.logoUrl} /> : <link rel="icon" href="/favicon.svg" type="image/svg+xml" />}
        <link rel="stylesheet" href="/app.css" />
        <style>{raw(brandTokens(b))}</style>
        {brand.css ? <style>{raw(brand.css)}</style> : null}
        {opts.head}
      </head>
      <body class={opts.bodyClass ?? ""} data-brand={brand.key}>
        {chrome ? (
          <header class="site">
            <a class="home" href="/">
              <div class="header-logo-svg">{raw(brand.logo)}</div>
              <div class="header-text">
                <div class="header-title">{b.name}</div>
                <div class="header-sub">{b.org}</div>
              </div>
            </a>
            {b.tagline ? <div class="header-tagline">{b.tagline}</div> : null}
          </header>
        ) : null}
        <div class="container">
          {flashes.length ? (
            <div class="flash-messages" role="status">
              {flashes.map(([kind, msg]) => <div class={`flash ${kind}`}>{msg}</div>)}
            </div>
          ) : null}
          {children}
        </div>
        {chrome ? (
          <footer class="site">
            <span>{b.copy.footer}</span>
            {b.orgUrl ? <a href={b.orgUrl} target="_blank" rel="noopener">{b.orgLinkLabel || b.orgUrl.replace(/^https?:\/\//, "")}</a> : null}
          </footer>
        ) : null}
        {chrome && brandPreviewOn(c) ? (
          <nav class="brand-preview" aria-label="Brand preview">
            <span>Brand</span>
            {Object.keys(brands).map((k) => (
              <a href={`?brand=${k}`} aria-current={k === brand.key ? "true" : undefined}>{k}</a>
            ))}
          </nav>
        ) : null}
        {opts.scripts}
      </body>
    </html>
  );
}

export function page(c: C, opts: LayoutOpts, children: Child, status = 200) {
  return c.html("<!DOCTYPE html>" + String(Layout(c, opts, children)), status as 200);
}

export function errorPage(c: C, title: string, message: string, status = 404) {
  return page(c, { title: `${title} · ${c.get("brand").config.name}`, bodyClass: "compact" }, (
    <div class="card" style="text-align:center; padding:2.5rem 1.5rem;">
      <h2 style="font-size:2rem; margin-bottom:0.5rem;">{title}</h2>
      <p class="muted" style="max-width:380px; margin:0 auto; line-height:1.6;">{message}</p>
    </div>
  ), status);
}
