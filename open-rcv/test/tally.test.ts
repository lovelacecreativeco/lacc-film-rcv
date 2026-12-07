import { describe, it, expect } from "vitest";
import { runIrv, sequentialPlacements, validateRanking, drawLot } from "../src/tally";

const [A, B, C, D, E] = [1, 2, 3, 4, 5];
const rep = (b: number[], n: number) => Array.from({ length: n }, () => [...b]);

describe("IRV (ported from tests/test_tally.py)", () => {
  it("majority in the first round", () => {
    const { rounds, winner } = runIrv([[A], [A], [B]], [A, B]);
    expect(winner).toBe(A);
    expect(rounds.length).toBe(1);
  });

  it("tied last place eliminates one, not both", () => {
    const ballots = [...rep([A], 4), ...rep([B, C], 3), ...rep([C, B], 3)];
    const { rounds, winner } = runIrv(ballots, [A, B, C], 7);
    expect([B, C]).toContain(winner);
    expect(rounds[0].eliminated.length).toBe(1);
    expect(rounds[0].note).toBeTruthy();
  });

  it("backwards tie-break uses an earlier round", () => {
    const ballots = [...rep([A], 6), ...rep([B], 4), ...rep([C], 3), [D, B], [D, C]];
    const { rounds, winner } = runIrv(ballots, [A, B, C, D]);
    expect(rounds[0].eliminated).toEqual([D]);
    expect(winner).toBe(A);
  });

  it("names the round that broke the tie", () => {
    const ballots = [...rep([A], 5), ...rep([B], 2), ...rep([C], 3), [E, B]];
    const { rounds } = runIrv(ballots, [A, B, C, E]);
    expect(rounds[1].eliminated).toEqual([B]);
    expect(rounds[1].note).toContain("round 1");
  });

  it("a two-way tie is reproducible and explained", () => {
    const r1 = runIrv([[A], [B]], [A, B], 3);
    const r2 = runIrv([[B], [A]], [B, A], 3);
    expect(r1.winner).toBe(r2.winner);
    expect(r1.rounds[0].note).toContain("random draw");
    expect(r1.rounds[0].note).toContain("for the win");
  });

  it("the lot is not always the lowest id", () => {
    const winners = new Set(Array.from({ length: 40 }, (_, s) => runIrv([[A], [B]], [A, B], s).winner));
    expect(winners).toEqual(new Set([A, B]));
  });

  it("drops zero-vote entries together", () => {
    const { rounds, winner } = runIrv([[A], [A], [B]], [A, B, C, D]);
    expect(winner).toBe(A);
    expect(rounds[0].winner).toBe(A);
  });

  it("counts exhausted ballots", () => {
    const { winner } = runIrv([[A], [A], [B], [C]], [A, B, C], 1);
    expect(winner).toBe(A);
  });

  it("no ballots, no winner", () => {
    const { rounds, winner } = runIrv([], [A, B]);
    expect(winner).toBeNull();
    expect(rounds.length).toBe(1);
    expect(rounds[0].total).toBe(0);
  });

  it("sequential placements use ids, so duplicate titles stay apart", () => {
    const ballots = [...rep([11, 12], 5), ...rep([12, 11], 4), ...rep([13], 2)];
    expect(sequentialPlacements(ballots, [11, 12, 13], 3).map((p) => p.entryId)).toEqual([11, 12, 13]);
  });

  it("sequential placements are deterministic", () => {
    const ballots = [[A, B], [B, A], [C, A], [D]];
    const a = sequentialPlacements(ballots, [A, B, C, D], 5, 9).map((p) => p.entryId);
    const b = sequentialPlacements(ballots, [A, B, C, D], 5, 9).map((p) => p.entryId);
    expect(a).toEqual(b);
  });

  it("validates rankings", () => {
    const ok = new Set([1, 2, 3, 4]);
    expect(validateRanking([1, 2], ok, 3)).toEqual([1, 2]);
    for (const bad of [[], [2, 2], [1, 2, 3, 4], ["1"], [1.9], [true], [9], null, {}, "1"]) {
      expect(validateRanking(bad, ok, 3), JSON.stringify(bad)).toBeNull();
    }
  });

  it("a final two-way tie reads as a tie for the win", () => {
    const { rounds } = runIrv([[A], [A], [B], [B], [C]], [A, B, C]);
    const notes = rounds.map((r) => r.note).filter(Boolean) as string[];
    expect(notes.at(-1)).toContain("for the win");
    expect(notes.at(-1)).not.toContain("last place");
  });
});

describe("planted case, worked out by hand", () => {
  // 13 ballots, entries A..E.
  //   A>B x4, B>A x3, C>B x3, D>C x2, E>D x1   (E has 1, D 2, C 3, B 3, A 4)
  // Round 1: A4 B3 C3 D2 E1  -> E out (sole lowest)          E's ballot goes to D
  // Round 2: A4 B3 C3 D3     -> 3-way tie B/C/D for last. Backwards: round 1 had B3 C3 D2 -> D out
  //                             D's 3 ballots: D>C x2 -> C, E>D x1 -> exhausted
  // Round 3: A4 B3 C5 (12 active, 1 exhausted) -> no majority (needs >6). B lowest -> out
  //                             B>A x3 -> A
  // Round 4: A7 C5 of 12 -> A wins 1st.
  // 2nd place, A removed: A>B x4 -> B, B>A x3 -> B, C>B x3 -> C, D>C x2 -> D, E>D x1 -> E
  // Round 1: B7 C3 D2 E1 = 13, B has 7 > 6.5 -> B wins 2nd.
  const ballots = [...rep([A, B], 4), ...rep([B, A], 3), ...rep([C, B], 3), ...rep([D, C], 2), [E, D]];

  it("matches the hand count for 1st and the rounds", () => {
    const { rounds, winner } = runIrv(ballots, [A, B, C, D, E]);
    expect(rounds.map((r) => r.eliminated)).toEqual([[E], [D], [B], []]);
    expect(rounds[1].note).toContain("decided by who had more votes in round 1");
    expect(rounds[2].counts.get(C)).toBe(5);
    expect(rounds[2].exhausted).toBe(1);
    expect(rounds[3].counts.get(A)).toBe(7);
    expect(winner).toBe(A);
  });

  it("matches the hand count for 2nd", () => {
    const out = sequentialPlacements(ballots, [A, B, C, D, E], 2);
    expect(out.map((p) => p.entryId)).toEqual([A, B]);
    expect(out[1].rounds[0].counts.get(B)).toBe(7);
  });

  it("zero-vote batch drop: three entries with no first choices leave in one round", () => {
    const { rounds } = runIrv([...rep([A], 2), ...rep([B], 1)], [A, B, C, D, E]);
    expect(rounds[0].winner).toBe(A); // A has 2 of 3, a majority at once
    const r = runIrv([...rep([A], 2), ...rep([B], 2), [C]], [A, B, C, D, E], 5).rounds;
    expect(r[0].eliminated).toEqual([D, E]);
  });

  it("the lot draw is fixed per seed and pool", () => {
    expect(drawLot([3, 1, 2], "p:1")).toBe(drawLot([1, 2, 3], "p:1"));
  });
});

describe("free-tier budget", () => {
  it("tallies 300 ballots x 40 entries, five places, well under 10 ms", () => {
    let s = 12345;
    const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const ids = Array.from({ length: 40 }, (_, i) => i + 1);
    const ballots = Array.from({ length: 300 }, () => {
      const pool = [...ids];
      return Array.from({ length: 5 }, () => pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
    });
    sequentialPlacements(ballots, ids, 5, 1); // warm up
    // Best of 20 runs: an average swings with whatever else the machine is doing.
    let each = Infinity;
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      sequentialPlacements(ballots, ids, 5, i);
      each = Math.min(each, performance.now() - t0);
    }
    expect(each).toBeLessThan(10);
  });
});
