import { raw } from "hono/html";
import type { C } from "../ctx";
import { ordinal, type Poll, type ShownPlacement } from "../db";
import { page } from "./layout";

const FULL_ROUNDS = 4; // the last few rounds get bars; earlier ones fold into one line each

/** Round-by-round breakdown for ONE place, so a 40-entry poll stays a small page.
 *  `base` is the page's own path; the place switcher links to `${base}?place=N#count`. */
export function RoundsBreakdown({ placements, place, base }: { placements: ShownPlacement[]; place: number; base: string }) {
  const p = placements.find((x) => x.place === place) ?? placements[0];
  if (!p) return null;
  const folded = p.rounds.length > FULL_ROUNDS + 1 ? p.rounds.slice(0, p.rounds.length - FULL_ROUNDS) : [];
  const shown = p.rounds.slice(folded.length);
  return (
    <div id="count">
      {placements.length > 1 ? (
        <nav class="place-tabs" aria-label="Which place">
          {placements.map((x) => (
            <a href={`${base}?place=${x.place}#count`} aria-current={x.place === p.place ? "true" : undefined}>{ordinal(x.place)}</a>
          ))}
        </nav>
      ) : null}
      <div class="election">
        <div class="election-head">
          <span class="what">{ordinal(p.place)} place election</span>
          <span class="who">→ {p.label}</span>
        </div>
        {folded.length ? (
          <ol class="folded-rounds">
            {folded.map((rd, i) => (
              <li><span class="round-num">Round {i + 1}</span> {rd.eliminated.length ? `Out: ${rd.eliminated.join(", ")}` : "Tally"}
                {rd.note ? <span class="round-note"> ({rd.note})</span> : null}</li>
            ))}
          </ol>
        ) : null}
        {shown.map((rd, j) => {
          const i = folded.length + j;
          const total = rd.total > 0 ? rd.total : 1;
          return (
            <div class="round-card">
              <div class="round-header">
                <span class="round-num">Round {i + 1}</span>
                {rd.winner ? `${rd.winner} wins` : rd.eliminated.length ? `Eliminated: ${rd.eliminated.join(", ")}` : "Tally"}
              </div>
              {rd.note ? <div class="round-note">{rd.note[0].toUpperCase() + rd.note.slice(1)}</div> : null}
              {rd.rows.map((row) => {
                const pct = Math.round((row.count / total) * 1000) / 10;
                return (
                  <div class="bar-row">
                    <div class="bar-label" title={row.title}>{row.title}{row.out ? <span class="elim-tag">OUT</span> : null}</div>
                    <div class="bar-track">
                      <div class={`bar-fill${row.win ? " winner-bar" : row.out ? " elim-bar" : ""}`} style={`width:${pct}%`}></div>
                    </div>
                    <div class="bar-pct">{pct}%</div>
                    <div class="bar-count">{row.count}</div>
                  </div>
                );
              })}
              {rd.exhausted > 0 ? (
                <div class="bar-row" style="opacity:0.5;">
                  <div class="bar-label">Exhausted ballots</div>
                  <div class="bar-track"></div>
                  <div class="bar-pct"></div>
                  <div class="bar-count">{rd.exhausted}</div>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ResultsPage(c: C, poll: Poll, placements: ShownPlacement[], ballots: number, entryCount: number, place = 1) {
  const b = c.get("brand").config;
  return page(c, { title: `${poll.name} results · ${b.name}`, head: <link rel="stylesheet" href="/results.css" /> }, (
    <>
      <div class="results-hero">
        <div class="eyebrow">Results</div>
        <h1 class="results-title">{poll.name}</h1>
        <div class="results-stats">
          <div class="results-stat"><div class="num">{ballots}</div><div class="lbl">Ballots cast</div></div>
          <div class="results-stat"><div class="num">{entryCount}</div><div class="lbl">{b.words.Entries}</div></div>
        </div>
      </div>
      {placements.length ? (
        <>
          <div class="standings">
            {placements.map((p) => (
              <div class={`standing-row place-${p.place}`}>
                <div class="standing-medal">{p.place}</div>
                <div style="min-width:0;">
                  <div class="standing-title">{p.label}</div>
                  {p.creator ? <div class="standing-creator">{p.creator}</div> : null}
                </div>
              </div>
            ))}
          </div>
          <div class="card">
            <details class="rounds" open={place !== 1}>
              <summary>Show how the votes were counted</summary>
              <RoundsBreakdown placements={placements} place={place} base={`/poll/${poll.id}/results`} />
            </details>
          </div>
        </>
      ) : <div class="card"><p class="muted">No ballots were counted.</p></div>}
    </>
  ));
}

const SHOW_CSS = `
  body.show .container { padding: 3vh 4vw; max-width: none; min-height: 100dvh; display: flex; flex-direction: column; }
  .show-head { text-align: center; margin-bottom: 2.5vh; }
  .show-brand { display: inline-flex; align-items: center; gap: 0.7em; font-family: var(--mono); text-transform: uppercase; letter-spacing: 0.14em; color: var(--muted); font-size: clamp(0.85rem, min(1.3vw, 2vh), 1.4rem); font-weight: 700; }
  .show-brand svg { width: 2.2em; height: 2.2em; }
  .show-brand img { height: 2.2em; width: auto; max-width: 8em; }
  .show-head h1 { font-size: clamp(2.2rem, min(5vw, 7.5vh), 6.5rem); margin-top: 1vh; overflow-wrap: anywhere; }
  .show-head .count { font-family: var(--mono); text-transform: uppercase; letter-spacing: 0.12em; color: var(--muted); font-size: clamp(0.8rem, min(1.1vw, 1.8vh), 1.2rem); margin-top: 1.2vh; }
  .stage { flex: 1; display: flex; flex-direction: column-reverse; justify-content: center; gap: 0.8vh; max-width: min(980px, 92vw); width: 100%; margin: 0 auto; }
  .place { display: grid; grid-template-columns: clamp(3.5rem, 7vw, 8rem) 1fr; align-items: center; border-top: 1px solid var(--border); padding: 1.1vh 1.2vw 0.8vh; position: relative; }
  .place .n { font-family: var(--display); font-size: clamp(2rem, min(4.4vw, 6.5vh), 6rem); font-weight: 900; color: var(--muted); line-height: 1; font-variant-numeric: tabular-nums; transition: color 0.4s ease, opacity 0.4s ease; opacity: 0.45; }
  .place .who { position: relative; min-height: 1.2em; }
  .place .t, .place .s { opacity: 0; transform: translateY(1.2vh); transition: opacity 0.6s ease, transform 0.6s ease; }
  .place .t { font-family: var(--display); text-transform: var(--display-case); letter-spacing: var(--display-tracking); font-size: clamp(1.6rem, min(4vw, 5.6vh), 4.6rem); font-weight: var(--display-weight); line-height: 1.02; overflow-wrap: anywhere; }
  .place .s { font-size: clamp(0.95rem, min(1.5vw, 2.2vh), 1.9rem); color: var(--muted); margin-top: 0.3vh; transition-delay: 0.15s; }
  .place .hidden-bar { position: absolute; left: 0; top: 50%; transform: translateY(-50%); font-family: var(--display); font-weight: var(--display-weight); text-transform: var(--display-case);
    font-size: clamp(1.4rem, min(3vw, 4.4vh), 3.6rem); color: var(--control); letter-spacing: 0.02em; transition: opacity 0.3s ease; white-space: nowrap; }
  .place.on .n { opacity: 1; }
  .place.on .t, .place.on .s { opacity: 1; transform: none; }
  .place.on .hidden-bar { opacity: 0; }
  .place.first { border-top: 2px solid var(--accent); border-radius: 0 0 var(--radius) var(--radius); }
  .place.first .t { font-size: clamp(1.9rem, min(4.6vw, 7vh), 6.2rem); }
  .place.first.on { background: linear-gradient(90deg, color-mix(in srgb, var(--accent) 16%, transparent), transparent 75%); }
  .place.first.on .n, .place.first.on .t { color: var(--accent); }
  .place.first.on .t { animation: winner 0.9s ease 0.1s both; }
  @keyframes winner { 0% { opacity: 0; transform: scale(0.94); letter-spacing: 0.06em; } 100% { opacity: 1; transform: none; } }
  .hint { text-align: center; color: var(--muted); font-size: clamp(0.8rem, 1vw, 1rem); margin-top: 1.5vh; transition: opacity 0.6s ease; }
  .hint.gone { opacity: 0; }
  .publish { display: flex; gap: 0.8rem; align-items: center; justify-content: center; flex-wrap: wrap; margin-top: 1.2vh; color: var(--muted); font-size: 0.85rem; opacity: 0; transition: opacity 0.6s ease; }
  .publish.ready { opacity: 1; }
  .hint kbd { border: 1px solid var(--border); border-radius: 4px; padding: 0.05rem 0.4rem; font-family: var(--mono); }
  @media (max-aspect-ratio: 3/4) { .stage { justify-content: flex-end; } }
  @media (prefers-reduced-motion: reduce) { .place .t, .place .s, .place .n, .hidden-bar { transition: none; transform: none; } .place.first.on .t { animation: none; } }`;

export function ResultsShow(c: C, poll: Poll, placements: ShownPlacement[], ballots: number, opts: { preview?: boolean; csrf?: string; all?: boolean } = {}) {
  const brand = c.get("brand");
  return page(c, {
    title: `${poll.name} results`, bodyClass: "compact show", chrome: false,
    head: <style>{raw(SHOW_CSS)}</style>, scripts: <script src="/reveal.js" defer></script>,
  }, (
    <>
      <div class="show-head">
        <div class="show-brand">{raw(brand.logo)}<span>{brand.config.name}</span></div>
        <h1>{poll.name}</h1>
        <div class="count">Ranked choice results · {ballots} ballots</div>
      </div>
      {placements.length ? (
        <>
          <div class="stage" id="stage" data-all={opts.all ? "1" : "0"}>
            {placements.map((p) => (
              <div class={`place${p.place === 1 ? " first" : ""}`} data-place={String(p.place)}>
                <div class="n">{p.place}</div>
                <div class="who">
                  <div class="hidden-bar" aria-hidden="true">{p.place === 1 ? "And the winner is…" : `Who takes ${ordinal(p.place)}?`}</div>
                  <div class="t">{p.label}</div>
                  {p.creator ? <div class="s">{p.creator}</div> : null}
                </div>
              </div>
            ))}
          </div>
          <div class="hint" id="hint">Press <kbd>Space</kbd> or click to reveal the next place, from last to first. <kbd>Backspace</kbd> goes back.</div>
          {opts.preview ? (
            <form method="post" action={`/admin/polls/${poll.id}/results/toggle`} class="publish" id="publish">
              <input type="hidden" name="csrf_token" value={opts.csrf} /><input type="hidden" name="back" value="reveal" />
              <span>Only you can see this. Phones still say results are coming.</span>
              <button class="btn btn-ghost btn-sm">Publish results to phones</button>
            </form>
          ) : null}
        </>
      ) : <p class="hint">No ballots were counted.</p>}
    </>
  ));
}
