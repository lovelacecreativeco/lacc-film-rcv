import type { C } from "../ctx";
import { ordinal, type Poll, type ShownPlacement } from "../db";
import { page } from "./layout";

/** Round-by-round breakdown, shared by the public page and the admin page. */
export function RoundsBreakdown({ placements }: { placements: ShownPlacement[] }) {
  return (
    <>
      {placements.map((p) => (
        <div class="election">
          <div class="election-head">
            <span class="what">{ordinal(p.place)} place election</span>
            <span class="who">→ {p.label}</span>
          </div>
          {p.rounds.map((rd, i) => {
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
                        <div class={`bar-fill${row.win ? " winner-bar" : row.out ? " elim-bar" : ""}`} style={`width:${pct}%`}>{pct > 8 ? `${pct}%` : ""}</div>
                      </div>
                      <div class="bar-count">{row.count}</div>
                    </div>
                  );
                })}
                {rd.exhausted > 0 ? (
                  <div class="bar-row" style="opacity:0.5;">
                    <div class="bar-label">Exhausted ballots</div>
                    <div class="bar-track"></div>
                    <div class="bar-count">{rd.exhausted}</div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}

export function ResultsPage(c: C, poll: Poll, placements: ShownPlacement[], ballots: number, entryCount: number) {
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
                <div class="standing-place">{ordinal(p.place)} place</div>
                <div style="min-width:0;">
                  <div class="standing-title">{p.label}</div>
                  {p.creator ? <div class="standing-creator">{p.creator}</div> : null}
                </div>
              </div>
            ))}
          </div>
          <div class="card">
            <details class="rounds">
              <summary>Show how the votes were counted</summary>
              <RoundsBreakdown placements={placements} />
            </details>
          </div>
        </>
      ) : <div class="card"><p class="muted">No ballots were counted.</p></div>}
    </>
  ));
}

const SHOW_CSS = `
  body.show .container { padding: 2vh 4vw; max-width: none; min-height: 92vh; display: flex; flex-direction: column; }
  .show-head { text-align: center; margin-bottom: 4vh; }
  .show-head .eyebrow { font-size: clamp(0.9rem, 1.4vw, 1.4rem); letter-spacing: 0.16em; font-weight: 700; }
  .show-head h1 { font-size: clamp(2.2rem, min(5.2vw, 8vh), 6rem); margin-top: 1vh; overflow-wrap: anywhere; }
  .stage { flex: 1; display: flex; flex-direction: column-reverse; justify-content: flex-end; gap: 2.2vh; max-width: 1500px; width: 100%; margin: 0 auto; }
  .place { display: grid; grid-template-columns: clamp(4rem, 8vw, 9rem) 1fr; align-items: center; border-top: 1px solid var(--border);
    padding: 2.2vh 0 1vh 1vw; opacity: 0; transform: translateY(1.5vh); transition: opacity 0.6s ease, transform 0.6s ease; }
  .place.on { opacity: 1; transform: none; }
  .place .n { font-family: var(--display); font-size: clamp(2.2rem, min(5vw, 7vh), 6rem); font-weight: 900; color: var(--muted); line-height: 1; font-variant-numeric: tabular-nums; }
  .place .t { font-family: var(--display); text-transform: var(--display-case); letter-spacing: var(--display-tracking); font-size: clamp(1.5rem, min(3.4vw, 4.6vh), 3.8rem); font-weight: var(--display-weight); line-height: 1.02; overflow-wrap: anywhere; }
  .place .s { font-size: clamp(0.95rem, min(1.6vw, 2.4vh), 1.8rem); color: var(--muted); margin-top: 0.6vh; }
  .place.first { border-top: 2px solid var(--accent); background: linear-gradient(90deg, color-mix(in srgb, var(--accent) 13%, transparent), transparent 70%); border-radius: 0 0 var(--radius) var(--radius); }
  .place.first .n, .place.first .t { color: var(--accent); }
  .place.first .t { font-size: clamp(2rem, min(5vw, 7vh), 5.6rem); }
  .hint { text-align: center; color: var(--muted); font-size: clamp(0.8rem, 1vw, 1rem); margin-top: 3vh; }
  .hint kbd { border: 1px solid var(--border); border-radius: 4px; padding: 0.05rem 0.4rem; font-family: var(--mono); }
  @media (prefers-reduced-motion: reduce) { .place { transition: none; transform: none; } }`;

export function ResultsShow(c: C, poll: Poll, placements: ShownPlacement[], ballots: number) {
  const b = c.get("brand").config;
  return page(c, {
    title: `${poll.name} results`, bodyClass: "compact show", chrome: false,
    head: <style>{SHOW_CSS}</style>, scripts: <script src="/reveal.js" defer></script>,
  }, (
    <>
      <div class="show-head">
        <div class="eyebrow">{b.org ? `${b.org} · ` : ""}Ranked choice results · {ballots} ballots</div>
        <h1>{poll.name}</h1>
      </div>
      {placements.length ? (
        <>
          <div class="stage" id="stage">
            {placements.map((p) => (
              <div class={`place${p.place === 1 ? " first" : ""}`} data-place={String(p.place)}>
                <div class="n">{p.place}</div>
                <div>
                  <div class="t">{p.label}</div>
                  {p.creator ? <div class="s">{p.creator}</div> : null}
                </div>
              </div>
            ))}
          </div>
          <div class="hint" id="hint">Press <kbd>Space</kbd> or click to reveal the next place, from last to first. <kbd>Backspace</kbd> goes back.</div>
        </>
      ) : <p class="hint">No ballots were counted.</p>}
    </>
  ));
}
