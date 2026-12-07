/**
 * Ranked-choice tabulation. Pure functions: no database, no HTTP.
 *
 * Everything is keyed by entry id, never by title, so two entries that share a
 * title are still two different candidates.
 *
 * Elimination rule (instant-runoff):
 *  - Each round, every ballot counts for its highest-ranked entry still in the race.
 *  - An entry with more than half of the active (non-exhausted) votes wins.
 *  - Otherwise ONE entry is eliminated: the one with the fewest votes.
 *      Exception: all entries with zero votes are dropped together when at least
 *      one entry has votes. That can never change the outcome.
 *  - Ties for last place are broken, in order, by:
 *      1. fewest votes in the most recent earlier round where the tied entries differ
 *         ("backwards" tie-break, the usual RCV rule),
 *      2. a lot drawn with a fixed seed, so the same ballots always give the same
 *         result and anyone can re-run it.
 *    Every tie-break is written into that round's `note`, so it shows on screen.
 */

export type Ranking = number[];

export interface Round {
  counts: Map<number, number>;
  exhausted: number;
  total: number;
  eliminated: number[];
  winner: number | null;
  note: string | null;
}

export interface Placement {
  place: number;
  entryId: number;
  rounds: Round[];
}

/** cyrb53: a small, fast, deterministic string hash (public domain). */
function hash53(str: string): number {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** Deterministic "drawing of lots" among tied ids. Returns the id to eliminate. */
export function drawLot(tied: number[], seed: string | number): number {
  const order = [...tied].sort((a, b) => a - b);
  const h = hash53(`rcv-lot:${seed}:${order.join(",")}`);
  return order[h % order.length];
}

export function runIrv(ballots: Ranking[], candidateIds: Iterable<number>, seed: string | number = 0):
  { rounds: Round[]; winner: number | null } {
  const ids = [...new Set(candidateIds)];
  const rounds: Round[] = [];
  if (ids.length === 0) return { rounds, winner: null };

  // Dense indices and typed arrays keep a 300 x 40 count far under the free plan's 10 ms CPU.
  const index = new Map(ids.map((id, i) => [id, i]));
  const n = ids.length;
  const alive = new Uint8Array(n).fill(1);
  let left = n;
  const prepared = ballots.map((b) => {
    const out: number[] = [];
    for (const id of b) { const i = index.get(id); if (i !== undefined) out.push(i); }
    return out;
  });
  const ptr = new Int32Array(prepared.length);
  const counts = new Int32Array(n);

  while (left > 0) {
    counts.fill(0);
    let exhausted = 0;
    for (let b = 0; b < prepared.length; b++) {
      const r = prepared[b];
      let p = ptr[b];
      while (p < r.length && !alive[r[p]]) p++;
      ptr[b] = p;
      if (p >= r.length) exhausted++;
      else counts[r[p]]++;
    }
    let total = 0;
    const countMap = new Map<number, number>();
    for (let i = 0; i < n; i++) if (alive[i]) { total += counts[i]; countMap.set(ids[i], counts[i]); }
    const rd: Round = { counts: countMap, exhausted, total, eliminated: [], winner: null, note: null };

    if (total === 0) {
      rounds.push(rd);
      return { rounds, winner: null };
    }

    // Leader: most votes, lowest id on a tie (matches the reference implementation).
    let leader = -1, best = -1;
    for (const [id, c] of countMap) if (c > best || (c === best && id < leader)) { leader = id; best = c; }
    if (best * 2 > total || left === 1) {
      rd.winner = leader;
      rounds.push(rd);
      return { rounds, winner: leader };
    }

    let elim: number[] = [];
    let low = Infinity;
    for (const [id, c] of countMap) {
      if (c === 0) elim.push(id);
      if (c < low) low = c;
    }
    if (!elim.length) {
      const tied = [...countMap].filter(([, c]) => c === low).map(([id]) => id);
      if (tied.length === 1) {
        elim = tied;
      } else {
        const { loser, note } = breakTie(tied, rounds, seed, tied.length === countMap.size);
        elim = [loser];
        rd.note = note;
      }
    }
    rd.eliminated = [...elim].sort((a, b) => a - b);
    rounds.push(rd);
    for (const id of elim) { alive[index.get(id)!] = 0; left--; }
    // When one entry is left, the next pass records it as the winner.
  }
  return { rounds, winner: null };
}

function breakTie(tied: number[], previous: Round[], seed: string | number, forWin: boolean) {
  const what = forWin ? (tied.length > 2 ? `${tied.length}-way tie for the win` : "tie for the win") : "tie for last place";
  let pool = [...tied];
  for (let back = 0; back < previous.length; back++) {
    const prev = previous[previous.length - 1 - back];
    const prevCounts = new Map(pool.map((id) => [id, prev.counts.get(id) ?? 0]));
    let low = Infinity;
    for (const c of prevCounts.values()) if (c < low) low = c;
    const narrowed = pool.filter((id) => prevCounts.get(id) === low);
    if (narrowed.length < pool.length) {
      pool = narrowed;
      if (pool.length === 1) {
        const roundNo = previous.length - back;
        return { loser: pool[0], note: `${what}, decided by who had more votes in round ${roundNo}` };
      }
    }
  }
  return {
    loser: drawLot(pool, seed),
    note: `${what}, decided by a random draw. The draw is fixed by the poll, so counting the same ballots again gives the same result`,
  };
}

/**
 * Run IRV for 1st place, remove the winner from every ballot, run again for
 * 2nd, and so on.
 */
export function sequentialPlacements(ballots: Ranking[], entryIds: number[], places = 5, seed: string | number = 0): Placement[] {
  let remaining = [...entryIds];
  let working = ballots.map((b) => [...b]);
  const out: Placement[] = [];
  for (let place = 1; place <= places; place++) {
    if (!remaining.length) break;
    const { rounds, winner } = runIrv(working, remaining, `${seed}:${place}`);
    if (winner === null) break;
    out.push({ place, entryId: winner, rounds });
    remaining = remaining.filter((id) => id !== winner);
    working = working.map((b) => b.filter((id) => id !== winner));
  }
  return out;
}

/**
 * A clean list of entry ids, or null when the ranking is not acceptable.
 * Rules: a list, 1..topN entries, every entry a real integer, no repeats,
 * every id an entry in this poll.
 */
export function validateRanking(raw: unknown, validIds: Set<number>, topN: number): number[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > topN) return null;
  if (raw.some((x) => typeof x !== "number" || !Number.isInteger(x))) return null;
  if (new Set(raw).size !== raw.length) return null;
  if (!raw.every((x) => validIds.has(x))) return null;
  return raw as number[];
}
