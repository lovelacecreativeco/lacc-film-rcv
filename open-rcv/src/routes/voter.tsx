// Voter pages: poll list, ballot, scan-in, slip link, vote, thank-you, results.
import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { categoryStyle } from "../brand";
import { clientIp, csrfToken, deviceId, flash, isHttps, sess, touch, type Env, type C } from "../ctx";
import { hmacHex, UUID_RE, uuid } from "../crypto";
import {
  all, codeUse, computeResults, count, db, entryLabels, findCode, first, getPoll, inGrace, localTime,
  normalizeCode, pollEntries, run, stillCounting, type Code, type Entry, type Poll,
} from "../db";
import {
  acceptPin, codeGuessingBlocked, codeSessionBlocked, markInRoom, noteWrongCode, pinOk, receiptFor, rememberReceipt,
  roomOk, scanNonce, scanOk, scanTokenValid, tooManyWrong, useDoorCode,
} from "../guards";
import { validateRanking } from "../tally";
import { canManage, whoAmI } from "./admin";
import { errorPage, jsonScript, page } from "../views/layout";
import { ResultsPage, ResultsShow } from "../views/results";

export const voter = new Hono<Env>();

const COOKIE_MAX_AGE = 365 * 86400;
const cookieName = (pollId: number) => `rcv_voter_${pollId}`;
const voterCookie = (c: C, pollId: number) => {
  const t = getCookie(c, cookieName(pollId)) ?? "";
  return UUID_RE.test(t) ? t : null;
};
/** One token per browser per poll, fixed when the ballot first loads. Two racing submits
 *  carry the same token, so the UNIQUE (poll_id, voter_token) index refuses the second. */
function pinVoterToken(c: C, pollId: number): string {
  const existing = voterCookie(c, pollId) ?? sess(c).voters?.[pollId];
  if (existing && UUID_RE.test(existing)) return existing;
  const s = touch(c);
  const t = uuid();
  const keys = Object.keys(s.voters ?? {});
  const voters: Record<string, string> = { ...(s.voters ?? {}) };
  for (const k of keys.slice(0, Math.max(0, keys.length - 8))) delete voters[k];
  voters[pollId] = t;
  s.voters = voters;
  return t;
}
const title = (c: C, t: string) => `${t} · ${c.get("brand").config.name}`;
const intParam = (v: string | undefined) => (/^\d{1,9}$/.test(v ?? "") ? Number(v) : NaN);

export function closedPage(c: C, poll: Poll | null) {
  const closedAt = poll?.closed_at && !poll.is_open ? localTime(c, poll.closed_at) : null;
  const watch = poll ? { scripts: <script src="/watch.js" defer data-poll={String(poll.id)} data-open={poll.is_open ? "1" : "0"} data-results={poll.results_visible && !poll.is_open ? "1" : "0"}></script> } : {};
  if (poll?.is_open) {
    return page(c, { title: title(c, poll.name), bodyClass: "compact", ...watch }, (
      <div class="card" style="text-align:center; padding:2.5rem 1.5rem;">
        <h2 style="font-size:2.2rem; margin-bottom:0.5rem;">Voting is still open</h2>
        <p class="muted" style="max-width:380px; margin:0 auto 1.25rem; line-height:1.6;">
          Results for <strong style="color:var(--text)">{poll.name}</strong> come after voting closes and the {c.get("brand").config.words.organizer} reveals them.
        </p>
        <a class="btn btn-primary" href={`/poll/${poll.id}`}>Go to the ballot</a>
      </div>
    ));
  }
  return page(c, { title: title(c, poll?.name ?? "Closed"), bodyClass: "compact", ...watch }, (
    <div class="card" style="text-align:center; padding:2.5rem 1.5rem;">
      <h2 style="font-size:2.2rem; margin-bottom:0.5rem;">{closedAt ? "Voting has closed" : "Voting isn't open yet"}</h2>
      <p class="muted" style="max-width:380px; margin:0 auto; line-height:1.6;">
        {closedAt ? (
          <>Voting for <strong style="color:var(--text)">{poll!.name}</strong> closed at {closedAt}. Results will be revealed by the {c.get("brand").config.words.organizer}.</>
        ) : (
          <><strong style="color:var(--text)">{poll?.name ?? "This poll"}</strong> opens when the {c.get("brand").config.words.organizer} starts voting. Keep this page and reload it then.</>
        )}
      </p>
    </div>
  ));
}

async function thankYou(c: C, poll: Poll, receipt: ReturnType<typeof receiptFor>) {
  const b = c.get("brand").config;
  const labels = receipt ? entryLabels(await pollEntries(c, poll.id)) : new Map<number, string>();
  return page(c, {
    title: title(c, "Ballot in"), bodyClass: "compact",
    scripts: <script src="/watch.js" defer data-poll={String(poll.id)} data-open={poll.is_open ? "1" : "0"} data-results={poll.results_visible && !poll.is_open ? "1" : "0"} data-thanks="1"></script>,
  }, (
    <div class="card" style="text-align:center; padding:2.5rem 1.5rem;">
      <div style="width:3.25rem; height:3.25rem; border-radius:50%; background:var(--accent); color:var(--on-accent); font-size:1.6rem; font-weight:900; line-height:3.25rem; margin:0 auto 1rem;" aria-hidden="true">&#10003;</div>
      <div class="eyebrow" style="margin-bottom:0.6rem;">{b.copy.thanksKicker}</div>
      <h2 style="font-size:2.4rem; margin-bottom:0.6rem;"><span class="hl">{b.copy.thanksTitle}</span></h2>
      <p class="muted" style="max-width:400px; margin:0 auto; line-height:1.6;">
        It counts for <strong style="color:var(--text)">{poll.name}</strong>. Results are revealed after voting closes.
      </p>
      <div id="watch-slot"></div>
      {receipt ? (
        <div style="margin:1.5rem auto 0; max-width:360px; text-align:left; border:1px solid var(--border); border-radius:var(--radius); padding:0.85rem 1rem; background:var(--bg);">
          <div class="section-label" style="margin-bottom:0.5rem;">Your receipt</div>
          <ol style="margin:0 0 0.6rem 1.2rem; font-size:0.92rem; line-height:1.6;">
            {receipt.picks.map((id) => <li>{labels.get(id) ?? "(removed)"}</li>)}
          </ol>
          <div class="muted" style="font-size:0.78rem;">
            {receipt.code ? `Code ${receipt.code.slice(0, 3)} ${receipt.code.slice(3)} · ` : ""}{localTime(c, receipt.at)}
          </div>
        </div>
      ) : null}
    </div>
  ));
}

// ── Poll list ────────────────────────────────────────────────────────────────
voter.get("/", async (c) => {
  const open = await all<Poll>(c, "SELECT * FROM poll WHERE is_open = 1 ORDER BY created_at DESC");
  if (open.length === 1) {
    const q = new URL(c.req.url).search;
    return c.redirect(`/poll/${open[0].id}${q}`);
  }
  const b = c.get("brand").config;
  return page(c, { title: b.name }, open.length ? (
    <div class="card">
      <h2>Open polls</h2>
      <p class="muted small" style="margin-bottom:1.25rem;">Pick a poll to cast your ranked ballot.</p>
      {open.map((p) => (
        <a href={`/poll/${p.id}`} class="poll-link">
          <div style="flex:1; min-width:0;">
            <div style="font-weight:700; color:var(--text);">{p.name}</div>
            {p.description ? <div class="muted small" style="margin-top:0.2rem;">{p.description}</div> : null}
          </div>
          <span class="badge badge-open">OPEN</span>
        </a>
      ))}
      <style>{`.poll-link{display:flex;align-items:center;gap:1rem;text-decoration:none;margin-bottom:.75rem;background:var(--bg);border:1px solid var(--border);border-radius:var(--radius);padding:1rem 1.25rem}.poll-link:hover{border-color:var(--accent)}`}</style>
    </div>
  ) : (
    <div class="card" style="text-align:center; padding:3rem 2rem;">
      <h2 style="margin-bottom:0.5rem;">No polls are open</h2>
      <p class="muted">Check back when the {b.words.organizer} opens voting.</p>
      <p style="margin-top:1.5rem;"><a class="btn btn-ghost btn-sm" href="/admin">Organizer login</a></p>
    </div>
  ));
});

// ── Ballot ───────────────────────────────────────────────────────────────────
voter.get("/poll/:id", async (c) => {
  const pollId = intParam(c.req.param("id"));
  const poll = Number.isNaN(pollId) ? null : await getPoll(c, pollId);
  if (!poll) return errorPage(c, "Page not found", "Check the link on your slip, or ask the organizer for the voting link.");
  const q = (k: string) => c.req.query(k) ?? "";

  if (!poll.is_open) {
    if (poll.results_visible) return c.redirect(`/poll/${pollId}/results`);
    const mine = receiptFor(c, pollId, normalizeCode(q("code")) || null);
    if (mine) return thankYou(c, poll, mine);
    return closedPage(c, poll);
  }

  const token = voterCookie(c, pollId);
  const votedHere = !!(token && (await first(c, "SELECT id FROM ballot WHERE poll_id = ? AND voter_token = ?", pollId, token)));
  if (votedHere && !poll.require_code && receiptFor(c, pollId)) return thankYou(c, poll, receiptFor(c, pollId));

  let code = "", codeError: string | null = null, pinError: string | null = null, typedCode = "";
  if (poll.require_code) {
    code = normalizeCode(q("code"));
    if (code) {
      // Back button after voting: this phone used this code, so show the receipt.
      const mine = receiptFor(c, pollId, code);
      if (mine) return thankYou(c, poll, mine);
      const bc = await findCode(c, poll, code);
      const use = bc ? await codeUse(c, pollId, bc.id) : null;
      if (!bc && (await codeGuessingBlocked(c))) {
        codeError = await tooManyWrong(c);
        code = "";
      } else if (!bc) {
        typedCode = code;
        await noteWrongCode(c, pollId);
        codeError = "That code isn't valid for this poll. Check it against your slip.";
        code = "";
      } else if (use && use.used_at !== null) {
        codeError = "That code was already used to vote in this poll. Each code works once per poll. " +
          "If this is your slip and you didn't vote, tell the organizer.";
        code = "";
      }
    }
  }

  if (poll.require_pin && !pinOk(c, poll)) {
    const pin = q("pin").replace(/\D/g, "").slice(0, 8);
    if (pin) {
      // The PIN is 4 digits, so unlike 6-character codes a locked-out phone is refused even with
      // the right PIN. Only this phone is locked: the rest of the room's WiFi keeps working.
      if (await codeSessionBlocked(c)) pinError = await tooManyWrong(c, "tries");
      else if (pin === poll.room_pin) acceptPin(c, poll, pin);
      else if (await codeGuessingBlocked(c)) pinError = await tooManyWrong(c, "tries");
      else {
        await noteWrongCode(c, pollId);
        pinError = "That isn't the room PIN. Check the number on the screen.";
      }
    }
  }

  let doorError: string | null = null;
  const door = normalizeCode(q("door"));
  if (poll.require_scan && !scanOk(c, poll) && door) {
    if (await useDoorCode(c, poll, door)) {
      markInRoom(c, poll, "door");
      // Drop the door code from the address bar, so a copied link doesn't carry it.
      return c.redirect(`/poll/${pollId}${code ? `?code=${code}` : ""}`);
    } else if (await codeGuessingBlocked(c)) {
      doorError = await tooManyWrong(c, "tries");
    } else {
      await noteWrongCode(c, pollId);
      doorError = "That code isn't valid. Each code works once, for 2 minutes. Ask the organizer for a new one.";
    }
  }
  const needScan = !scanOk(c, poll);
  if (needScan && code) {
    // Came from a slip: keep the code, so scanning the screen lands on the ballot.
    const s = touch(c);
    s.pending = { ...(s.pending ?? {}), [pollId]: code };
  }

  if (code && roomOk(c, poll)) {
    const bc = (await findCode(c, poll, code))!;
    await codeUse(c, pollId, bc.id, true);
    await run(c, "UPDATE code_use SET opened_at = ? WHERE code_id = ? AND poll_id = ? AND opened_at IS NULL", c.get("now"), bc.id, pollId);
  }

  deviceId(c); // fix this phone's id now, so two racing submits share it
  pinVoterToken(c, pollId); // and this browser's ballot token, so a double tap can only count once
  const entries = await pollEntries(c, pollId);
  return ballotPage(c, poll, entries, {
    alreadyVoted: votedHere && !poll.require_code, votedHere, code, codeError,
    needPin: !pinOk(c, poll), pinError, needScan, doorError, scanError: q("scan") === "expired", typedCode,
  });
});

interface BallotState {
  alreadyVoted: boolean; votedHere: boolean; code: string; codeError: string | null;
  needPin: boolean; pinError: string | null; needScan: boolean; doorError: string | null; scanError: boolean; typedCode?: string;
}

/** Fields that are the same on every entry (e.g. one semester). Hidden on the ballot. */
function sharedMeta(entries: Entry[]): string[] {
  if (entries.length < 2) return [];
  return (["category", "tags", "detail1", "detail2"] as const).filter((k) => new Set(entries.map((e) => e[k])).size === 1);
}

function ballotPage(c: C, poll: Poll, entries: Entry[], st: BallotState) {
  const b = c.get("brand").config;
  const W = b.words;
  const askCode = !!poll.require_code && !st.code;
  let body;
  if (st.alreadyVoted) {
    body = (
      <div class="card"><div class="voted-banner">
        <h2 style="margin-bottom:0.5rem;">Already voted</h2>
        <p class="muted">A ballot has already been sent from this browser for this poll.</p>
      </div></div>
    );
  } else if (!entries.length) {
    body = (
      <div class="card"><div class="voted-banner">
        <h2 style="margin-bottom:0.5rem;">No {W.entries} yet</h2>
        <p class="muted">Nothing has been added to vote on yet. Check back soon.</p>
      </div></div>
    );
  } else if (st.needScan) {
    body = (
      <div class="card" style="text-align:center; padding:2rem 1.25rem;">
        <h2 style="margin-bottom:0.5rem;">{st.code ? "Now scan the QR on the screen" : "Scan the QR on the screen"}</h2>
        {st.scanError ? <div class="flash error" style="margin:0.75rem 0 1rem; text-align:left;">That QR code has expired. It changes every few seconds, so scan the one on the screen now.</div> : null}
        <p class="muted" style="font-size:0.9rem; line-height:1.6; max-width:340px; margin:0 auto;">
          Point your phone camera at the QR code on the screen at the front of the room.{" "}
          {st.code ? "Your slip's code is saved, so you won't need to type it. " : ""}
          A link or photo from someone else won't work.
        </p>
        <details style="margin-top:1.25rem; text-align:left;" open={!!st.doorError}>
          <summary style="color:var(--accent2-hi); font-size:0.88rem; text-align:center;">Can't scan?</summary>
          <p class="muted" style="font-size:0.85rem; line-height:1.55; margin:0.75rem 0;">Ask the {W.organizer}. They'll read you a 6-character code.</p>
          {st.doorError ? <div class="flash error" style="margin-bottom:0.75rem;">{st.doorError}</div> : null}
          <form method="get" action={`/poll/${poll.id}`} autocomplete="off">
            {st.code ? <input type="hidden" name="code" value={st.code} /> : null}
            <input type="text" name="door" aria-label={`Code from the ${W.organizer}`} inputmode="text" autocapitalize="characters"
              spellcheck={false} maxlength={12} placeholder="6 characters" required class="big-input" />
            <button type="submit" class="btn btn-secondary btn-block">Continue</button>
          </form>
        </details>
      </div>
    );
  } else if (askCode || st.needPin) {
    body = (
      <div class="card">
        <h2 style="margin-bottom:0.4rem;">{askCode && st.needPin ? "Enter your code and the room PIN" : askCode ? "Enter your ballot code" : "Enter the room PIN"}</h2>
        <p class="muted" style="font-size:0.88rem; line-height:1.55; margin-bottom:1rem;">
          {askCode ? "Your code is the 6 characters on the slip you got at the door. " : ""}
          {st.needPin ? "The room PIN is the 4-digit number on the screen at the front." : ""}
        </p>
        {st.codeError ? <div class="flash error" style="margin-bottom:1rem;">{st.codeError}</div> : null}
        {st.pinError ? <div class="flash error" style="margin-bottom:1rem;">{st.pinError}</div> : null}
        <form method="get" action={`/poll/${poll.id}`} autocomplete="off">
          {askCode ? (
            <>
              <label for="code-input" style="display:block; margin-bottom:0.3rem;">Ballot code</label>
              <input type="text" name="code" id="code-input" inputmode="text" autocapitalize="characters" spellcheck={false}
                maxlength={12} placeholder="ABC 123" required autofocus class="big-input" value={st.typedCode || undefined} />
            </>
          ) : st.code ? <input type="hidden" name="code" value={st.code} /> : null}
          {st.needPin ? (
            <>
              <label for="pin-input" style="display:block; margin-bottom:0.3rem;">Room PIN</label>
              <input type="text" name="pin" id="pin-input" inputmode="numeric" pattern="[0-9]*" maxlength={8}
                placeholder="4 digits" required autofocus={!askCode} class="big-input pin" />
            </>
          ) : null}
          <button type="submit" class="btn btn-primary btn-block">Start voting</button>
        </form>
        {st.votedHere && poll.require_code ? (
          <p class="muted" style="font-size:0.78rem; margin-top:0.85rem;">This phone already sent a ballot. Lending your phone to a friend? They need their own slip.</p>
        ) : null}
        <p class="muted" style="font-size:0.78rem; margin-top:0.85rem;">No slip? Ask the {W.organizer} at the front.</p>
      </div>
    );
  } else {
    const data = {
      order: entries.map((e) => e.id),
      entries: Object.fromEntries(entries.map((e) => {
        const cat = categoryStyle(b, e.category);
        return [e.id, {
          title: e.title, creator: e.creator, category: cat?.label ?? "", color: cat?.color ?? "",
          tags: e.tags.split(",").map((t) => t.trim()).filter(Boolean).join(", "),
          detail1: e.detail1, detail2: e.detail2, source: e.source,
        }];
      })),
      topN: poll.top_n, shuffle: !!poll.shuffle, shared: sharedMeta(entries),
      orderKey: `rcv-order-${poll.id}-${st.code}`, words: { entry: W.entry, entries: W.entries },
    };
    body = (
      <>
        {jsonScript("ballot-data", data)}
        <form method="post" action={`/poll/${poll.id}/vote`} id="ballot-form">
          <input type="hidden" name="csrf_token" value={csrfToken(c)} />
          <input type="hidden" name="ranking" id="ranking-input" />
          <input type="hidden" name="code" value={st.code} />
          <div id="step-view">
            <div class="card" id="step-card">
              <div class="step-header">
                <div class="step-pip-row" id="pip-row"></div>
                <div class="step-label" id="step-label"></div>
              </div>
              <div class="picks-so-far" id="picks-so-far" style="display:none;"></div>
              <div class="step-prompt">
                <div class="pick-num" id="pick-num"></div>
                <h2 class="pick-label step-heading" id="pick-label" tabindex={-1} style="margin:0;"></h2>
                <div class="pick-sub" id="pick-sub"></div>
              </div>
              <div id="entry-list" role="list"></div>
              <div class="step-actions">
                <button type="button" class="btn-step" id="back-btn"></button>
                <button type="button" class="btn-step primary" id="done-btn"></button>
              </div>
            </div>
          </div>
          <div id="review-view" style="display:none;">
            <div class="card">
              <h2 class="step-heading" id="review-heading" tabindex={-1}>Your picks</h2>
              <ul class="review-list" id="review-list"></ul>
              <div class="review-actions">
                <button type="submit" class="btn btn-primary" id="submit-btn">Submit my ballot</button>
                <button type="button" class="btn btn-ghost" id="restart-btn">Start over</button>
              </div>
              <p class="muted" style="font-size:0.78rem; margin-top:0.6rem;">
                Tap a pick to change it. {poll.require_code ? `Code ${st.code.slice(0, 3)} ${st.code.slice(3)}. ` : ""}Locked in once submitted.
              </p>
            </div>
          </div>
        </form>
        <noscript><div class="flash error">This ballot needs JavaScript. Turn it on, or use another browser.</div></noscript>
      </>
    );
  }
  return page(c, {
    title: title(c, poll.name), bodyClass: "compact",
    head: <link rel="stylesheet" href="/ballot.css" />,
    scripts: <script src="/ballot.js" defer></script>,
  }, (
    <>
      <div style="margin-bottom:1.5rem;">
        <div class="eyebrow ballot-kicker">{poll.is_open ? <><span class="rec-dot" aria-hidden="true"></span> {b.copy.openKicker}</> : "Ballot"}</div>
        <h1 class="poll-title">{poll.name}</h1>
        {poll.description ? <div class="poll-desc">{poll.description}</div> : null}
      </div>
      {body}
    </>
  ));
}

// ── Scan the screen ──────────────────────────────────────────────────────────
voter.get("/in/:id/:token", async (c) => {
  const pollId = intParam(c.req.param("id"));
  const poll = Number.isNaN(pollId) ? null : await getPoll(c, pollId);
  if (!poll) return errorPage(c, "Page not found", "Check the link on your slip, or ask the organizer for the voting link.");
  if (!poll.is_open) return c.redirect(`/poll/${pollId}`);
  const token = c.req.param("token");
  if (!(await scanTokenValid(c, poll, token))) return c.redirect(`/poll/${pollId}?scan=expired`);
  markInRoom(c, poll, token.split("-", 1)[0]);
  const code = sess(c).pending?.[pollId];
  // Plain link from here on: copying the address bar shares nothing useful.
  return c.redirect(`/poll/${pollId}${code ? `?code=${code}` : ""}`);
});

// ── Slip link ────────────────────────────────────────────────────────────────
function slipPage(c: C, code: string, polls: Poll[], error: string | null) {
  const W = c.get("brand").config.words;
  return page(c, { title: title(c, "Vote"), bodyClass: "compact", head: <link rel="stylesheet" href="/ballot.css" /> }, (
    <div class="card">
      {code && polls.length ? (
        <>
          <h2 style="margin-bottom:0.4rem;">Which event are you at?</h2>
          <p class="muted" style="font-size:0.88rem; line-height:1.55; margin-bottom:1rem;">Your code works once in each of these.</p>
          {polls.map((p) => <a href={`/poll/${p.id}?code=${code}`} class="btn btn-primary btn-block" style="margin-bottom:0.6rem;">{p.name}</a>)}
        </>
      ) : code ? (
        <>
          <h2 style="margin-bottom:0.4rem;">Voting isn't open right now</h2>
          <p class="muted" style="font-size:0.88rem; line-height:1.55;">
            Keep your slip and scan it again when the {W.organizer} starts voting. The same slip works for each event it was handed out for.
          </p>
        </>
      ) : (
        <>
          <h2 style="margin-bottom:0.4rem;">Enter your ballot code</h2>
          <p class="muted" style="font-size:0.88rem; line-height:1.55; margin-bottom:1rem;">It's the 6 characters on the slip you got at the door.</p>
          {error ? <div class="flash error" style="margin-bottom:1rem;">{error}</div> : null}
          <form method="get" action="/v" autocomplete="off">
            <input type="text" name="code" inputmode="text" autocapitalize="characters" spellcheck={false}
              maxlength={12} placeholder="ABC 123" required autofocus aria-label="Ballot code" class="big-input" />
            <button type="submit" class="btn btn-primary btn-block">Continue</button>
          </form>
        </>
      )}
    </div>
  ));
}

const slip = async (c: C) => {
  const code = normalizeCode(c.req.param("code") || c.req.query("code"));
  if (!code) return slipPage(c, "", [], null);
  const bc = await first<Code>(c, "SELECT * FROM ballot_code WHERE code = ?", code);
  const polls = bc ? await all<Poll>(c, "SELECT * FROM poll WHERE book_id = ? AND is_open = 1 ORDER BY created_at", bc.book_id) : [];
  if (!polls.length && !(await first(c, "SELECT id FROM poll WHERE is_open = 1 AND require_code = 1"))) {
    // Nothing to vote in: say the same for any code, so the slip page can't be
    // used to test made-up codes while no poll is open.
    return slipPage(c, code, [], null);
  }
  if (!bc) {
    if (await codeGuessingBlocked(c)) return slipPage(c, "", [], await tooManyWrong(c));
    await noteWrongCode(c, 0);
    return slipPage(c, "", [], "That code isn't valid. Check it against your slip.");
  }
  if (polls.length === 1) return c.redirect(`/poll/${polls[0].id}?code=${code}`);
  return slipPage(c, code, polls, null);
};
voter.get("/v", slip);
voter.get("/v/:code", slip);

// Small JSON for pages that wait (thank-you, not open yet): they reload when this changes.
voter.get("/poll/:id/state", async (c) => {
  const poll = await getPoll(c, intParam(c.req.param("id")));
  if (!poll) return c.json({ error: "not found" }, 404);
  c.header("Cache-Control", "no-store");
  return c.json({ open: !!poll.is_open, results: !!poll.results_visible && !poll.is_open });
});

// ── Results ──────────────────────────────────────────────────────────────────
voter.get("/poll/:id/results", async (c) => {
  const pollId = intParam(c.req.param("id"));
  const poll = Number.isNaN(pollId) ? null : await getPoll(c, pollId);
  if (!poll) return errorPage(c, "Page not found", "Check the link, or ask the organizer.");
  // Never show a live tally: results are public only once the poll is closed. The organizer may
  // run the projector reveal before publishing, so phones don't show the winner ahead of the room.
  const preview = !!c.req.query("show") && !poll.is_open && !poll.results_visible && !stillCounting(poll, c.get("now")) && canManage(await whoAmI(c), poll);
  if (!preview && (poll.is_open || !poll.results_visible)) return closedPage(c, poll);
  const entries = await pollEntries(c, pollId);
  const placements = await computeResults(c, poll, entries);
  const ballots = await count(c, "SELECT COUNT(*) AS n FROM ballot WHERE poll_id = ? AND voided = 0", pollId);
  if (c.req.query("show")) return ResultsShow(c, poll, placements, ballots, { preview, csrf: preview ? csrfToken(c) : "", all: c.req.query("all") === "1" });
  const place = Math.min(5, Math.max(1, parseInt(c.req.query("place") ?? "1", 10) || 1));
  return ResultsPage(c, poll, placements, ballots, entries.length, place);
});

// ── Vote ─────────────────────────────────────────────────────────────────────
voter.post("/poll/:id/vote", async (c) => {
  const pollId = intParam(c.req.param("id"));
  const poll = Number.isNaN(pollId) ? null : await getPoll(c, pollId);
  if (!poll) return errorPage(c, "Page not found", "Check the link on your slip, or ask the organizer for the voting link.");
  const form = c.get("form");
  const code = normalizeCode(form.code);
  const now = c.get("now");
  if (!poll.is_open) {
    const bc = await findCode(c, poll, code);
    if (!inGrace(poll, bc ? await codeUse(c, pollId, bc.id) : null, now)) {
      flash(c, "Voting closed before this ballot was sent.", "error");
      return c.redirect(`/poll/${pollId}`);
    }
  }
  const back = () => c.redirect(`/poll/${pollId}?${code ? `code=${code}&` : ""}retry=1`);

  let raw: unknown = null;
  try { raw = JSON.parse(form.ranking || "[]"); } catch { raw = null; }
  const ids = new Set((await all<{ id: number }>(c, "SELECT id FROM entry WHERE poll_id = ?", pollId)).map((r) => r.id));
  const ranking = validateRanking(raw, ids, poll.top_n);
  if (!ranking) {
    flash(c, `That ballot wasn't valid. Pick between 1 and ${poll.top_n} different ${c.get("brand").config.words.entries}.`, "error");
    return back();
  }
  if (!pinOk(c, poll)) { flash(c, "Enter the room PIN shown on the screen first.", "error"); return back(); }
  if (!scanOk(c, poll)) { flash(c, "Scan the QR code on the screen at the front first.", "error"); return back(); }

  const device = deviceId(c);
  let token: string;
  if (poll.require_code) {
    const bc = await findCode(c, poll, code);
    if (!bc && (await codeGuessingBlocked(c))) {
      flash(c, await tooManyWrong(c), "error");
      return c.redirect(`/poll/${pollId}`);
    }
    // One phone may vote for several people (each with their own code), so every
    // coded ballot gets its own token.
    token = uuid();
    let counted = false;
    if (bc) {
      await codeUse(c, pollId, bc.id, true);
      // Claim the code and store the ballot in one transaction: the UPDATE only
      // succeeds for an unused code, and the INSERT only runs when it did, so two
      // submits can't both win.
      const [, ins] = await db(c).batch([
        db(c).prepare("UPDATE code_use SET used_at = ? WHERE code_id = ? AND poll_id = ? AND used_at IS NULL").bind(now, bc.id, pollId),
        db(c).prepare(
          "INSERT INTO ballot (poll_id, voter_token, ranking, submitted_at, code_id, device_id) " +
          "SELECT ?, ?, ?, ?, ?, ? WHERE changes() = 1").bind(pollId, token, JSON.stringify(ranking), now, bc.id, device),
      ]);
      counted = ins.meta.changes === 1;
    }
    if (!counted) {
      if (receiptFor(c, pollId, code)) return c.redirect(`/poll/${pollId}/thanks`); // double tap: the first submit counted
      if (bc && (await first(c, "SELECT id FROM ballot WHERE poll_id = ? AND code_id = ? AND device_id = ?", pollId, bc.id, device))) {
        // Two submits from this phone raced on flaky WiFi; the other one counted.
        return c.redirect(`/poll/${pollId}/thanks`);
      }
      if (!bc) await noteWrongCode(c, pollId); // only made-up codes count as guessing
      flash(c, "That code isn't valid or has already been used in this poll.", "error");
      return c.redirect(`/poll/${pollId}`);
    }
  } else {
    const nonce = poll.require_scan ? scanNonce(c, poll) : null;
    if (nonce && (await first(c, "SELECT id FROM ballot WHERE poll_id = ? AND scan_nonce = ?", pollId, nonce))) {
      flash(c, "This scan already sent a ballot. Each scan of the screen counts once.", "error");
      return c.redirect(`/poll/${pollId}`);
    }
    // A cap per network keeps a script from stuffing an Open poll (and the free plan's quota).
    // It is far above one room's pace: a whole class voting in the same minute stays under it.
    const net = (await hmacHex(c.get("secret"), `net:${clientIp(c)}`)).slice(0, 12);
    const limit = Number(c.env.OPEN_NETWORK_LIMIT ?? "0");
    if (limit > 0 && (await count(c, "SELECT COUNT(*) AS n FROM ballot WHERE poll_id = ? AND net = ? AND submitted_at > ?", pollId, net, now - 60_000)) >= limit) {
      await run(c, "INSERT INTO hit (bucket, at) VALUES (?, ?)", `netcap:${pollId}`, now); // shown to the admin
      flash(c, "Lots of ballots just came from this network. Your picks are saved: wait a minute, then send again.", "error");
      return back();
    }
    const hadCookie = !!voterCookie(c, pollId);
    token = pinVoterToken(c, pollId);
    try {
      await run(c, "INSERT INTO ballot (poll_id, voter_token, ranking, submitted_at, device_id, scan_nonce, net) VALUES (?, ?, ?, ?, ?, ?, ?)",
        pollId, token, JSON.stringify(ranking), now, device, nonce, net);
    } catch (e) {
      if (!/UNIQUE/i.test(String(e))) throw e;
      // A double tap: both submits left before the first answer came back, so neither had the voter
      // cookie yet, and the other one counted. A second vote after that carries the cookie and is refused.
      if (!nonce && !hadCookie && (await first(c, "SELECT id FROM ballot WHERE poll_id = ? AND voter_token = ?", pollId, token))) {
        return c.redirect(`/poll/${pollId}/thanks`);
      }
      flash(c, nonce ? "This scan already sent a ballot. Each scan of the screen counts once."
        : "A ballot has already been sent from this browser.", "error");
      return c.redirect(`/poll/${pollId}`);
    }
  }

  rememberReceipt(c, pollId, poll.require_code ? code : "", ranking);
  const opts = { path: "/", maxAge: COOKIE_MAX_AGE, httpOnly: true, sameSite: "Lax" as const, secure: isHttps(c) };
  setCookie(c, cookieName(pollId), token, opts);
  setCookie(c, "rcv_device", device, opts);
  return c.redirect(`/poll/${pollId}/thanks`);
});

voter.get("/poll/:id/thanks", async (c) => {
  const pollId = intParam(c.req.param("id"));
  const poll = Number.isNaN(pollId) ? null : await getPoll(c, pollId);
  if (!poll) return errorPage(c, "Page not found", "Check the link on your slip, or ask the organizer for the voting link.");
  return thankYou(c, poll, receiptFor(c, pollId));
});
