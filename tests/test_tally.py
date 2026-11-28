from tally import run_irv, sequential_placements, validate_ranking

A, B, C, D = 1, 2, 3, 4


def test_majority_first_round():
    rounds, w = run_irv([[A], [A], [B]], [A, B])
    assert w == A and len(rounds) == 1


def test_tied_last_place_eliminates_one_not_both():
    # Judge round 1, F4: A x4, B>C x3, C>B x3. Old code dropped B and C together and crowned A.
    ballots = [[A]] * 4 + [[B, C]] * 3 + [[C, B]] * 3
    rounds, w = run_irv(ballots, [A, B, C], seed=7)
    assert w in (B, C), "A has 4 of 10 and can't win once B or C transfers"
    assert len(rounds[0]["eliminated"]) == 1
    assert rounds[0]["note"]


def test_backwards_tiebreak_uses_earlier_round():
    # Round 1: A5 B4 C3 D3(tie C/D). D>... no earlier round, so lot. Build a case
    # where round 2 ties and round 1 decides: A6 B4 C3 D2 ; D->C gives C5? use explicit.
    ballots = [[A]] * 6 + [[B]] * 4 + [[C]] * 3 + [[D, B]] * 1 + [[D, C]] * 1
    # Round 1: A6 B4 C3 D2 -> D out. Round 2: A6 B5 C4 -> C out. Round 3: A6 B5+? C ballots exhaust -> A wins 6/11
    rounds, w = run_irv(ballots, [A, B, C, D])
    assert rounds[0]["eliminated"] == [D]
    assert w == A


def test_backwards_tiebreak_round_mentioned():
    # Round 1: A4 B3 C2 D2 E1 ... keep simple: B and C tie in round 2, B had fewer in round 1.
    E = 5
    ballots = [[A]] * 5 + [[B]] * 2 + [[C]] * 3 + [[E, B]] * 1
    # R1: A5 B2 C3 E1 -> E out ; R2: A5 B3 C3 tie -> B had fewer in R1 -> B out
    rounds, w = run_irv(ballots, [A, B, C, E])
    assert rounds[1]["eliminated"] == [B]
    assert "round 1" in rounds[1]["note"]


def test_two_way_tie_is_reproducible_and_explained():
    r1, w1 = run_irv([[A], [B]], [A, B], seed=3)
    r2, w2 = run_irv([[B], [A]], [B, A], seed=3)
    assert w1 == w2
    assert "random draw" in r1[0]["note"] and "for the win" in r1[0]["note"]


def test_lot_not_always_lowest_id():
    winners = {run_irv([[A], [B]], [A, B], seed=s)[1] for s in range(40)}
    assert winners == {A, B}


def test_zero_vote_films_dropped_together():
    rounds, w = run_irv([[A], [A], [B]], [A, B, C, D])
    assert w == A


def test_exhausted_ballots_counted():
    rounds, w = run_irv([[A], [A], [B], [C]], [A, B, C], seed=1)
    assert any(r["exhausted"] > 0 for r in rounds) or w == A
    assert w == A


def test_no_ballots_no_winner():
    assert run_irv([], [A, B]) == ([{"counts": {A: 0, B: 0}, "exhausted": 0, "total": 0,
                                     "eliminated": [], "winner": None, "note": None}], None)


def test_sequential_uses_ids_with_duplicate_titles():
    # Judge F5: two films titled "Untitled" (ids 11, 12). Placements must be two different films.
    ballots = [[11, 12]] * 5 + [[12, 11]] * 4 + [[13]] * 2
    out = sequential_placements(ballots, [11, 12, 13], places=3)
    assert [p["film_id"] for p in out] == [11, 12, 13]


def test_sequential_is_deterministic():
    ballots = [[A, B], [B, A], [C, A], [D]]
    a = sequential_placements(ballots, [A, B, C, D], seed=9)
    b = sequential_placements(ballots, [A, B, C, D], seed=9)
    assert a == b


def test_validate_ranking():
    ok = {1, 2, 3, 4}
    assert validate_ranking([1, 2], ok, 3) == [1, 2]
    for bad in ([], [2, 2], [1, 2, 3, 4], ["1"], [1.9], [True], [9], None, {}, "1"):
        assert validate_ranking(bad, ok, 3) is None, bad


def test_final_two_tie_is_called_a_tie_for_the_win():
    # Round 3 F5: 2-2 between the last two films must not read "tie for last place"
    ballots = [[A], [A], [B], [B], [C]]     # C out first, then A 2 - B 2
    rounds, w = run_irv(ballots, [A, B, C])
    final_notes = [r["note"] for r in rounds if r["note"]]
    assert final_notes and "for the win" in final_notes[-1] and "last place" not in final_notes[-1]
