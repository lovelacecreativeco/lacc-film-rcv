// Property checks that run the app's own functions over every case of a small domain.
//   node verify/check.mjs irv     sequential IRV against an independent reference, every ballot set up to the bound
//   node verify/check.mjs grace   the 90-second grace window and the countdown, every point on a time grid
// SRC=<dir> points at another copy of src/ (used to show each check fails on a seeded defect).
import { build } from "esbuild";
import path from "node:path";

const SRC = process.env.SRC || path.join(import.meta.dirname, "..", "src");
async function load(entry) {
  const out = await build({ entryPoints: [path.join(SRC, entry)], bundle: true, write: false, format: "esm", platform: "neutral", logLevel: "silent" });
  return import("data:text/javascript," + encodeURIComponent(out.outputFiles[0].text));
}

let checks = 0, fails = 0;
function expect(ok, what) {
  checks++;
  if (!ok) { fails++; if (fails <= 10) console.log(`FAIL ${what}`); }
}

// ── Reference IRV, written from the rules in the README, sharing no code with src/tally.ts ──
function refRound(ballots, alive) {
  const counts = new Map([...alive].map((id) => [id, 0]));
  let exhausted = 0;
  for (const b of ballots) {
    const top = b.find((id) => alive.has(id));
    if (top === undefined) exhausted++; else counts.set(top, counts.get(top) + 1);
  }
  return { counts, exhausted };
}

/** Does `winner` follow the rules, given the rounds the app reported? Checks each round from scratch. */
function auditRounds(ballots, ids, rounds, winner) {
  const alive = new Set(ids);
  for (let r = 0; r < rounds.length; r++) {
    const rd = rounds[r];
    const { counts, exhausted } = refRound(ballots, alive);
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    for (const id of alive) if (rd.counts.get(id) !== counts.get(id)) return `round ${r + 1}: count for ${id} is ${rd.counts.get(id)}, hand count ${counts.get(id)}`;
    if (rd.exhausted !== exhausted) return `round ${r + 1}: exhausted ${rd.exhausted}, hand count ${exhausted}`;
    if (rd.total + rd.exhausted !== ballots.length) return `round ${r + 1}: active + exhausted != ballots`;
    if (total === 0) return winner === null ? null : "a winner with no votes";
    const best = Math.max(...counts.values());
    if (rd.winner !== null) {
      if (!(best * 2 > total || alive.size === 1)) return `round ${r + 1}: winner without a majority`;
      if (counts.get(rd.winner) !== best) return `round ${r + 1}: winner is not the leader`;
      if (r !== rounds.length - 1 || rd.winner !== winner) return "winner is not the last round's";
      return null;
    }
    if (best * 2 > total) return `round ${r + 1}: a majority was missed`;
    const low = Math.min(...counts.values());
    const zeros = [...counts].filter(([, n]) => n === 0).map(([id]) => id);
    const el = rd.eliminated;
    if (zeros.length) {
      if (el.length !== zeros.length || !zeros.every((z) => el.includes(z))) return `round ${r + 1}: zero-vote entries not dropped together`;
    } else {
      if (el.length !== 1) return `round ${r + 1}: eliminated ${el.length}, must be exactly one`;
      if (counts.get(el[0]) !== low) return `round ${r + 1}: eliminated an entry that was not last`;
      const tied = [...counts].filter(([, n]) => n === low).length;
      if (tied > 1 && !rd.note) return `round ${r + 1}: a tie was broken with no note`;
      if (tied === 1 && rd.note) return `round ${r + 1}: a note with no tie`;
    }
    for (const id of el) { if (!alive.has(id)) return "eliminated twice"; alive.delete(id); }
  }
  return "ran out of rounds without a result";
}

async function irv() {
  const { runIrv, sequentialPlacements } = await load("tally.ts");
  const IDS = [1, 2, 3, 4];
  // Every ranking of 1 or 2 of the 4 entries: 4 + 12 = 16 kinds of ballot.
  const kinds = [];
  for (const a of IDS) { kinds.push([a]); for (const b of IDS) if (b !== a) kinds.push([a, b]); }
  const MAX = Number(process.env.MAX_BALLOTS || 4);
  let sets = 0;
  // Every multiset of up to MAX ballots.
  function* multisets(start, size, acc) {
    yield acc;
    if (size === 0) return;
    for (let i = start; i < kinds.length; i++) yield* multisets(i, size - 1, [...acc, kinds[i]]);
  }
  for (const ballots of multisets(0, MAX, [])) {
    sets++;
    const { rounds, winner } = runIrv(ballots, IDS, 7);
    const problem = auditRounds(ballots, IDS, rounds, winner);
    expect(problem === null, `IRV ${JSON.stringify(ballots)}: ${problem}`);
    // Deterministic: the same ballots in another order give the same winner.
    expect(runIrv([...ballots].reverse(), IDS, 7).winner === winner, `IRV ${JSON.stringify(ballots)}: order of ballots changed the winner`);
    const places = sequentialPlacements(ballots, IDS, 4, 7);
    const won = places.map((p) => p.entryId);
    expect(new Set(won).size === won.length, `placements ${JSON.stringify(ballots)}: an entry placed twice`);
    expect(places.every((p, i) => p.place === i + 1), `placements ${JSON.stringify(ballots)}: places not 1..n`);
    if (places.length) expect(places[0].entryId === runIrv(ballots, IDS, "7:1").winner, `placements ${JSON.stringify(ballots)}: 1st place is not the IRV winner`);
    // Liveness: with any vote cast, a winner is reached.
    if (ballots.length) expect(winner !== null, `IRV ${JSON.stringify(ballots)}: no winner although ballots name entries`);
  }
  return `exhaustive: ${sets} ballot sets (every multiset of up to ${MAX} ballots over 16 ballot kinds, 4 entries)`;
}

async function grace() {
  const { inGrace, stillCounting, GRACE_SECONDS } = await load("db.ts");
  const S = 1000, closed = 1_000_000 * S;
  let points = 0;
  for (const isOpen of [0, 1]) for (const requireCode of [0, 1]) for (const hasClose of [0, 1]) for (const published of [0, 1])
    for (const opened of [null, closed - 60 * S, closed, closed + S]) for (const dt of [-5, 0, 1, 45, 89, 90, 91, 300]) {
      points++;
      const now = closed + dt * S;
      const poll = { is_open: isOpen, require_code: requireCode, closed_at: hasClose ? closed : null, results_visible: published };
      const use = opened === null ? null : { opened_at: opened };
      const g = inGrace(poll, use, now);
      const want = isOpen ? true : !published && !!(requireCode && hasClose && opened !== null && opened <= closed && now - closed < GRACE_SECONDS * S);
      expect(g === want, `inGrace published=${published} open=${isOpen} code=${requireCode} closed=${hasClose} opened=${opened === null ? "never" : (opened - closed) / S} t=${dt}s: got ${g}, want ${want}`);
      const left = stillCounting(poll, now);
      const wantLeft = isOpen || !hasClose || !requireCode ? 0 : Math.max(0, Math.floor(GRACE_SECONDS - dt));
      expect(left === wantLeft, `stillCounting t=${dt}s: got ${left}, want ${wantLeft}`);
      // Invariant: results can be revealed (left == 0) only when no late ballot could still be accepted.
      if (!isOpen && g) expect(left > 0, `t=${dt}s: a late ballot is accepted while the countdown says 0`);
    }
  return `exhaustive: ${points} points (open, codes, close time, published, ballot opened, 8 times around the 90 s edge)`;
}

const which = process.argv[2];
const run = { irv, grace }[which];
if (!run) { console.error("usage: node verify/check.mjs irv|grace"); process.exit(2); }
const level = await run();
console.log(`${fails ? "FAIL" : "PASS"} ${which}: ${checks} checks, ${fails} failed. ${level}`);
process.exit(fails ? 1 : 0);
