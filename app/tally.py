"""
Ranked-choice tabulation. Pure functions: no database, no Flask.

Everything is keyed by film id, never by title, so two films that share a
title are still two different candidates.

Elimination rule (instant-runoff):
  * Each round, every ballot counts for its highest-ranked film still in the race.
  * A film with more than half of the active (non-exhausted) votes wins.
  * Otherwise ONE film is eliminated: the one with the fewest votes.
      - Exception: all films with zero votes are dropped together when at least
        one film has votes. That can never change the outcome.
  * Ties for last place are broken, in order, by:
      1. fewest votes in the most recent earlier round where the tied films differ
         ("backwards" tie-break, the usual RCV rule),
      2. a lot drawn with a fixed seed, so the same ballots always give the same
         result and anyone can re-run it.
    Every tie-break is written into that round's `note`, so it shows on screen.
"""
import random


def _draw_lot(tied_ids, seed):
    """Deterministic 'drawing of lots' among tied ids. Returns the id to eliminate."""
    order = sorted(tied_ids)
    rng = random.Random(f"rcv-lot:{seed}:{','.join(map(str, order))}")
    return rng.choice(order)


def run_irv(ballots, candidate_ids, seed=0):
    """
    ballots       : list of rankings, each a list of film ids (best first)
    candidate_ids : iterable of film ids in this race
    seed          : fixed value used only when a tie must be broken by lot

    Returns (rounds, winner_id). Each round is a dict:
        counts     {film_id: votes}
        exhausted  ballots with no remaining choice
        total      active votes
        eliminated [film_id, ...]  (empty in the final round)
        winner     film_id or None
        note       human-readable tie-break explanation, or None
    winner_id is None only when no ballot ranks any candidate.
    """
    remaining = set(candidate_ids)
    rounds = []
    if not remaining:
        return rounds, None

    while remaining:
        counts = {fid: 0 for fid in remaining}
        exhausted = 0
        for ballot in ballots:
            top = next((fid for fid in ballot if fid in remaining), None)
            if top is None:
                exhausted += 1
            else:
                counts[top] += 1
        total = sum(counts.values())
        rd = {"counts": counts, "exhausted": exhausted, "total": total,
              "eliminated": [], "winner": None, "note": None}

        if total == 0:
            rounds.append(rd)
            return rounds, None

        leader = max(counts, key=lambda f: (counts[f], -f))
        if counts[leader] * 2 > total or len(remaining) == 1:
            rd["winner"] = leader
            rounds.append(rd)
            return rounds, leader

        zeros = [fid for fid, c in counts.items() if c == 0]
        if zeros:
            elim = zeros
        else:
            low = min(counts.values())
            tied = [fid for fid, c in counts.items() if c == low]
            if len(tied) == 1:
                elim = tied
            else:
                loser, note = _break_tie(tied, rounds, seed, for_win=len(tied) == len(counts))
                elim = [loser]
                rd["note"] = note

        rd["eliminated"] = sorted(elim)
        rounds.append(rd)
        remaining -= set(elim)
        # When one film is left, the next pass records it as the winner.

    return rounds, None


def _break_tie(tied, previous_rounds, seed, for_win=False):
    """Return (film_id_to_eliminate, note)."""
    what = (f"{len(tied)}-way tie for the win" if len(tied) > 2 else "tie for the win") if for_win \
        else "tie for last place"
    pool = list(tied)
    for back, prev in enumerate(reversed(previous_rounds)):
        prev_counts = {fid: prev["counts"].get(fid, 0) for fid in pool}
        low = min(prev_counts.values())
        narrowed = [fid for fid in pool if prev_counts[fid] == low]
        if len(narrowed) < len(pool):
            pool = narrowed
            if len(pool) == 1:
                round_no = len(previous_rounds) - back
                return pool[0], (f"{what}, decided by who had more votes in round {round_no}")
    loser = _draw_lot(pool, seed)
    return loser, (f"{what}, decided by a random draw. The draw is fixed by the poll, "
                   "so counting the same ballots again gives the same result")


def sequential_placements(ballots, film_ids, places=5, seed=0):
    """
    Run IRV for 1st place, remove the winner from every ballot, run again for
    2nd, and so on. Returns [{place, film_id, rounds}, ...].
    """
    remaining = list(film_ids)
    working = [list(b) for b in ballots]
    out = []
    for place in range(1, places + 1):
        if not remaining:
            break
        rounds, winner = run_irv(working, remaining, seed=f"{seed}:{place}")
        if winner is None:
            break
        out.append({"place": place, "film_id": winner, "rounds": rounds})
        remaining = [f for f in remaining if f != winner]
        working = [[f for f in b if f != winner] for b in working]
    return out


def validate_ranking(raw, valid_ids, top_n):
    """
    Return a clean list of film ids, or None when the ranking is not acceptable.
    Rules: a JSON list, 1..top_n entries, every entry a real int (not bool,
    float or string), no repeats, every id a film in this poll.
    """
    if not isinstance(raw, list) or not (1 <= len(raw) <= top_n):
        return None
    if any(type(x) is not int for x in raw):
        return None
    if len(set(raw)) != len(raw):
        return None
    if not set(raw) <= set(valid_ids):
        return None
    return raw
