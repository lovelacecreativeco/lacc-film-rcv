import json
import re
import pytest

import app as rcv
from app import app, db, Poll, Film, Ballot, BallotCode, CodeBook, CodeUse

PW = "correct-horse-battery"


@pytest.fixture(autouse=True)
def fresh_db():
    with app.app_context():
        db.drop_all()
        rcv.upgrade_schema()
    for lim in (rcv.login_fail_ip, rcv.login_fail_session, rcv.bad_code_ip, rcv.bad_code_session):
        lim.hits.clear()
    rcv.wrong_codes_seen.clear()
    yield


def csrf_from(client, url, required=True):
    html = client.get(url).get_data(as_text=True)
    m = re.search(r'name="csrf_token" value="([^"]+)"', html)
    if not m and not required:
        # Page has no POST form (code entry, "already voted"). A scripted attacker
        # can still get a token for its session from any form page.
        return csrf_from(client, "/admin/login")
    assert m, f"no csrf token on {url}"
    return m.group(1)


def admin_client():
    c = app.test_client()
    tok = csrf_from(c, "/admin/login")
    r = c.post("/admin/login", data={"password": PW, "csrf_token": tok})
    assert r.status_code == 302 and r.headers["Location"].endswith("/admin")
    return c


def make_poll(require_code=True, top_n=3, films=("A", "B", "C", "D"), codes=5, open_=True,
              book_id=None, require_pin=False):
    with app.app_context():
        p = Poll(name="Test", top_n=top_n, require_code=require_code, require_pin=require_pin)
        if book_id:
            p.book_id = book_id
        elif require_code:
            p.book = CodeBook(name="Test codes")
        db.session.add(p); db.session.flush()
        ids = []
        for i, t in enumerate(films):
            f = Film(poll_id=p.id, title=t, student=f"S{i}", sort_order=i)
            db.session.add(f); db.session.flush(); ids.append(f.id)
        made = [c.code for c in rcv.new_codes(p.book_id, codes)] if codes else []
        p.is_open = open_
        if open_ and require_pin:
            p.room_pin = "4321"
        db.session.commit()
        return p.id, ids, made


def book_of(poll_id):
    with app.app_context():
        return db.session.get(Poll, poll_id).book_id


def cast(poll_id, ranking, code=None, client=None):
    c = client or app.test_client()          # new client = new browser / private window
    url = f"/poll/{poll_id}" + (f"?code={code}" if code else "")
    tok = csrf_from(c, url, required=False)
    data = {"ranking": json.dumps(ranking), "csrf_token": tok}
    if code:
        data["code"] = code
    return c.post(f"/poll/{poll_id}/vote", data=data)


def counted(poll_id):
    with app.app_context():
        return Ballot.query.filter_by(poll_id=poll_id, voided=False).count()


# ── The must-not-break property: one code, one counted ballot ────────────────

def test_fifty_private_windows_one_code_one_ballot():
    pid, ids, codes = make_poll()
    results = [cast(pid, [ids[0]], code=codes[0]).headers["Location"] for _ in range(50)]
    assert results[0].endswith("/thanks")
    assert all(not r.endswith("/thanks") for r in results[1:])
    assert counted(pid) == 1


def test_no_code_no_ballot():
    pid, ids, _ = make_poll()
    c = app.test_client()
    tok = csrf_from(c, f"/poll/{pid}", required=False)
    r = c.post(f"/poll/{pid}/vote", data={"ranking": json.dumps([ids[0]]), "csrf_token": tok})
    assert not r.headers["Location"].endswith("/thanks")
    assert counted(pid) == 0


def test_each_code_votes_once_even_from_one_phone():
    pid, ids, codes = make_poll(codes=3)
    phone = app.test_client()
    for code in codes:
        assert cast(pid, [ids[1]], code=code, client=phone).headers["Location"].endswith("/thanks")
    assert counted(pid) == 3


def test_code_from_another_poll_rejected():
    pid1, ids1, codes1 = make_poll()
    pid2, ids2, _ = make_poll()
    r = cast(pid2, [ids2[0]], code=codes1[0])
    assert not r.headers["Location"].endswith("/thanks")
    assert counted(pid2) == 0


def test_code_is_case_and_space_insensitive():
    pid, ids, codes = make_poll()
    messy = codes[0][:3].lower() + " " + codes[0][3:].lower()
    assert cast(pid, [ids[0]], code=messy).headers["Location"].endswith("/thanks")


def test_wrong_codes_are_rate_limited_per_phone():
    pid, ids, codes = make_poll()
    guesser = app.test_client()
    for i in range(10):
        cast(pid, [ids[0]], code=f"ZZZZ{i:02d}", client=guesser)
    # further wrong guesses are refused without being checked...
    html = guesser.get(f"/poll/{pid}?code=ZZZZ99").get_data(as_text=True)
    assert "Too many wrong codes" in html
    # ...but a real code always works (round 4 F1: never refuse a right answer)
    assert cast(pid, [ids[0]], code=codes[0], client=guesser).headers["Location"].endswith("/thanks")


def test_one_student_cannot_lock_out_the_room():
    # Round 3 F1: same IP for everyone (school WiFi). 60 wrong codes from one phone,
    # then 10 honest students on the same network must all get through.
    pid, ids, codes = make_poll(codes=12)
    guesser = app.test_client()
    for i in range(60):
        cast(pid, [ids[0]], code=f"ZZ{i:04d}", client=guesser)
    ok = sum(cast(pid, [ids[1]], code=c).headers["Location"].endswith("/thanks") for c in codes[:10])
    assert ok == 10


def test_used_code_retry_does_not_count_as_guessing():
    pid, ids, codes = make_poll()
    cast(pid, [ids[0]], code=codes[0])
    for _ in range(15):
        cast(pid, [ids[0]], code=codes[0])        # someone keeps retrying a used slip
    assert rcv.wrong_codes_seen.get(pid, 0) == 0


# ── Malformed rankings (judge F6) ────────────────────────────────────────────

@pytest.mark.parametrize("bad", ["repeat", "too_many", "string", "float", "bool", "foreign", "empty"])
def test_malformed_ranking_rejected(bad):
    pid, ids, codes = make_poll(top_n=3)
    rk = {
        "repeat": [ids[0], ids[0]], "too_many": ids[:4], "string": [str(ids[0])],
        "float": [ids[0] + 0.5], "bool": [True], "foreign": [99999], "empty": [],
    }[bad]
    r = cast(pid, rk, code=codes[0])
    assert not r.headers["Location"].endswith("/thanks")
    assert counted(pid) == 0
    with app.app_context():   # a rejected ballot must not burn the code
        assert not CodeUse.query.filter(CodeUse.used_at.isnot(None)).count()


# ── Cookie-only mode still blocks the same browser ───────────────────────────

def test_cookie_mode_same_browser_blocked():
    pid, ids, _ = make_poll(require_code=False, codes=0)
    c = app.test_client()
    assert cast(pid, [ids[0]], client=c).headers["Location"].endswith("/thanks")
    assert not cast(pid, [ids[0]], client=c).headers["Location"].endswith("/thanks")
    assert counted(pid) == 1


def test_bogus_long_cookie_ignored():
    pid, ids, _ = make_poll(require_code=False, codes=0)
    c = app.test_client()
    c.set_cookie(f"rcv_voter_{pid}", "x" * 200)
    assert cast(pid, [ids[0]], client=c).headers["Location"].endswith("/thanks")


# ── Admin protections (judge F8, F9, F10, F15) ───────────────────────────────

def test_post_without_csrf_rejected():
    c = admin_client()
    pid, _, _ = make_poll(open_=False)
    r = c.post(f"/admin/polls/{pid}/ballots/clear", headers={"Origin": "https://evil.example"})
    assert r.status_code == 400


def test_student_cannot_lock_out_admin():
    # Round 3 F2: wrong passwords from another browser on the same WiFi
    student = app.test_client()
    for _ in range(5):
        student.post("/admin/login", data={"password": "nope", "csrf_token": csrf_from(student, "/admin/login")})
    admin_client()     # asserts a successful login


def test_login_lockout_after_five_failures():
    c = app.test_client()
    for _ in range(5):
        c.post("/admin/login", data={"password": "nope", "csrf_token": csrf_from(c, "/admin/login")})
    r = c.post("/admin/login", data={"password": PW, "csrf_token": csrf_from(c, "/admin/login")})
    assert r.status_code == 429


def test_results_hidden_while_open():
    c = admin_client()
    pid, ids, codes = make_poll()
    with app.app_context():
        p = db.session.get(Poll, pid); p.results_visible = True; db.session.commit()
    html = app.test_client().get(f"/poll/{pid}/results").get_data(as_text=True)
    assert "Show how the votes were counted" not in html and "Voting" in html


def test_open_resets_results_visible():
    c = admin_client()
    pid, ids, codes = make_poll(open_=False)
    with app.app_context():
        p = db.session.get(Poll, pid); p.results_visible = True; db.session.commit()
    c.post(f"/admin/polls/{pid}/open", data={"csrf_token": csrf_from(c, f"/admin/polls/{pid}")})
    with app.app_context():
        p = db.session.get(Poll, pid)
        assert p.is_open and not p.results_visible


def test_cannot_delete_film_while_open():
    c = admin_client()
    pid, ids, _ = make_poll()
    c.post(f"/admin/polls/{pid}/films/{ids[0]}/delete", data={"csrf_token": csrf_from(c, f"/admin/polls/{pid}")})
    with app.app_context():
        assert Film.query.filter_by(poll_id=pid).count() == 4


def test_void_removes_ballot_from_tally_and_restore_brings_it_back():
    c = admin_client()
    pid, ids, codes = make_poll()
    cast(pid, [ids[0]], code=codes[0]); cast(pid, [ids[1]], code=codes[1]); cast(pid, [ids[1]], code=codes[2])
    with app.app_context():
        bid = Ballot.query.filter_by(poll_id=pid).order_by(Ballot.id.desc()).first().id
    tok = csrf_from(c, f"/admin/polls/{pid}")
    c.post(f"/admin/polls/{pid}/ballots/{bid}/void", data={"csrf_token": tok})
    assert counted(pid) == 2
    c.post(f"/admin/polls/{pid}/ballots/{bid}/void", data={"csrf_token": tok})
    assert counted(pid) == 3


def test_admin_page_and_print_render():
    c = admin_client()
    pid, ids, codes = make_poll()
    cast(pid, [ids[0]], code=codes[0])
    html = c.get(f"/admin/polls/{pid}").get_data(as_text=True)
    assert codes[0] in html and "Void" in html
    assert codes[1] in c.get(f"/admin/books/{book_of(pid)}/print").get_data(as_text=True)


def test_duplicate_titles_shown_apart_in_export():
    c = admin_client()
    pid, ids, codes = make_poll(films=("Untitled", "Untitled", "Static"), codes=3)
    cast(pid, [ids[0], ids[1]], code=codes[0]); cast(pid, [ids[0]], code=codes[1]); cast(pid, [ids[1]], code=codes[2])
    with app.app_context():
        p = db.session.get(Poll, pid); p.is_open = False; db.session.commit()
    rows = c.get(f"/admin/polls/{pid}/export/winners").get_data(as_text=True).strip().splitlines()[1:]
    students = [r.split(",")[1] for r in rows]
    assert students[:2] == ["S0", "S1"]


def test_refuses_default_secrets(monkeypatch):
    import importlib, subprocess, sys, os
    env = dict(os.environ, SECRET_KEY="change-me-in-prod", ADMIN_PASSWORD="admin123")
    r = subprocess.run([sys.executable, "-c", "import app"], cwd=os.path.dirname(rcv.__file__),
                       env=env, capture_output=True, text=True)
    assert r.returncode != 0 and "SECRET_KEY" in r.stderr


# ── Round 2: honest students must not see errors ─────────────────────────────

def test_back_after_vote_shows_receipt_not_error():
    pid, ids, codes = make_poll()
    phone = app.test_client()
    cast(pid, [ids[0], ids[1]], code=codes[0], client=phone)
    html = phone.get(f"/poll/{pid}?code={codes[0]}").get_data(as_text=True)
    assert "Your ballot is in" in html and "already used" not in html
    assert "A" in html and codes[0][:3] in html


def test_used_code_on_another_phone_is_still_refused():
    pid, ids, codes = make_poll()
    cast(pid, [ids[0]], code=codes[0])
    html = app.test_client().get(f"/poll/{pid}?code={codes[0]}").get_data(as_text=True)
    assert "already used" in html


def test_double_submit_lands_on_thanks():
    pid, ids, codes = make_poll()
    phone = app.test_client()
    tok = csrf_from(phone, f"/poll/{pid}?code={codes[0]}")
    data = {"ranking": json.dumps([ids[0]]), "csrf_token": tok, "code": codes[0]}
    assert phone.post(f"/poll/{pid}/vote", data=data).headers["Location"].endswith("/thanks")
    assert phone.post(f"/poll/{pid}/vote", data=data).headers["Location"].endswith("/thanks")
    assert counted(pid) == 1


def test_ballot_open_at_close_gets_grace_period():
    c = admin_client()
    pid, ids, codes = make_poll()
    phone = app.test_client()
    tok = csrf_from(phone, f"/poll/{pid}?code={codes[0]}")          # opened before close
    c.post(f"/admin/polls/{pid}/close", data={"csrf_token": csrf_from(c, f"/admin/polls/{pid}")})
    r = phone.post(f"/poll/{pid}/vote", data={"ranking": json.dumps([ids[0]]), "csrf_token": tok, "code": codes[0]})
    assert r.headers["Location"].endswith("/thanks")
    # a code first opened after close gets nothing
    late = app.test_client()
    tok2 = csrf_from(late, f"/poll/{pid}?code={codes[1]}", required=False)
    r2 = late.post(f"/poll/{pid}/vote", data={"ranking": json.dumps([ids[0]]), "csrf_token": tok2, "code": codes[1]})
    assert not r2.headers["Location"].endswith("/thanks")
    assert counted(pid) == 1


def test_grace_period_expires():
    from datetime import datetime, timedelta
    pid, ids, codes = make_poll()
    phone = app.test_client()
    tok = csrf_from(phone, f"/poll/{pid}?code={codes[0]}")
    with app.app_context():
        p = db.session.get(Poll, pid); p.is_open = False
        p.closed_at = datetime.utcnow() - timedelta(seconds=rcv.GRACE_SECONDS + 5); db.session.commit()
    r = phone.post(f"/poll/{pid}/vote", data={"ranking": json.dumps([ids[0]]), "csrf_token": tok, "code": codes[0]})
    assert not r.headers["Location"].endswith("/thanks")


def test_projector_view_renders_places():
    c = admin_client()
    pid, ids, codes = make_poll()
    cast(pid, [ids[2]], code=codes[0]); cast(pid, [ids[2]], code=codes[1])
    with app.app_context():
        p = db.session.get(Poll, pid); p.is_open = False; p.results_visible = True; db.session.commit()
    html = app.test_client().get(f"/poll/{pid}/results?show=1").get_data(as_text=True)
    assert 'data-place="1"' in html and ">C<" in html


def test_ballot_copy_never_invites_voting_for_others():
    pid, ids, codes = make_poll()
    phone = app.test_client()
    cast(pid, [ids[0]], code=codes[0], client=phone)
    html = phone.get(f"/poll/{pid}").get_data(as_text=True)
    assert "vote for someone else" not in html.lower()


# ── Round 3 ──────────────────────────────────────────────────────────────────

def test_admin_sees_ballots_from_one_phone():
    c = admin_client()
    pid, ids, codes = make_poll()
    phone = app.test_client()
    cast(pid, [ids[0]], code=codes[0], client=phone)
    cast(pid, [ids[0]], code=codes[1], client=phone)
    cast(pid, [ids[1]], code=codes[2])
    html = c.get(f"/admin/polls/{pid}").get_data(as_text=True)
    assert "×2" in html and "1 phone sent more than one ballot" in html


def test_reveal_and_export_wait_for_grace():
    c = admin_client()
    pid, ids, codes = make_poll()
    cast(pid, [ids[0]], code=codes[0])
    c.post(f"/admin/polls/{pid}/close", data={"csrf_token": csrf_from(c, f"/admin/polls/{pid}")})
    c.post(f"/admin/polls/{pid}/results/toggle", data={"csrf_token": csrf_from(c, f"/admin/polls/{pid}")})
    with app.app_context():
        assert not db.session.get(Poll, pid).results_visible
    assert c.get(f"/admin/polls/{pid}/export/winners").status_code == 302


def test_print_marks_codes_and_skips_printed_ones():
    c = admin_client()
    pid, ids, codes = make_poll(codes=3)
    first = c.get(f"/admin/books/{book_of(pid)}/print").get_data(as_text=True)
    assert all(code in first for code in codes)
    second = c.get(f"/admin/books/{book_of(pid)}/print").get_data(as_text=True)
    assert not any(code in second for code in codes)
    assert codes[0] in c.get(f"/admin/books/{book_of(pid)}/print?all=1").get_data(as_text=True)


def test_print_uses_public_url(monkeypatch):
    c = admin_client()
    pid, ids, codes = make_poll(codes=1)
    monkeypatch.setenv("PUBLIC_URL", "https://vote.example.edu")
    html = c.get(f"/admin/books/{book_of(pid)}/print").get_data(as_text=True)
    assert f"https://vote.example.edu/v/{codes[0]}" in html and "vote.example.edu/v<" in html


def test_clear_ballots_frees_their_codes():
    c = admin_client()
    pid, ids, codes = make_poll()
    cast(pid, [ids[0]], code=codes[0])
    with app.app_context():
        p = db.session.get(Poll, pid); p.is_open = False; db.session.commit()
    c.post(f"/admin/polls/{pid}/ballots/clear", data={"csrf_token": csrf_from(c, f"/admin/polls/{pid}")})
    with app.app_context():
        assert CodeUse.query.filter_by(poll_id=pid).count() == 0


def test_styled_404():
    html = app.test_client().get("/poll/99999").get_data(as_text=True)
    assert "Page not found" in html and "Cinema" in html


def test_racing_submits_from_one_phone_both_land_on_thanks():
    pid, ids, codes = make_poll()
    phone = app.test_client()
    tok = csrf_from(phone, f"/poll/{pid}?code={codes[0]}")
    data = {"ranking": json.dumps([ids[0]]), "csrf_token": tok, "code": codes[0]}
    first = phone.post(f"/poll/{pid}/vote", data=data)
    with phone.session_transaction() as sess:      # simulate the loser's cookie overwriting the winner's
        sess.pop("receipts", None)
    phone.delete_cookie("rcv_device")
    second = phone.post(f"/poll/{pid}/vote", data=data)
    assert first.headers["Location"].endswith("/thanks") and second.headers["Location"].endswith("/thanks")
    assert counted(pid) == 1


# ── Code books, room PIN, import winners ─────────────────────────────────────

def test_one_slip_votes_once_in_each_poll_of_its_book():
    day1, ids1, codes = make_poll(codes=3)
    day2, ids2, _ = make_poll(codes=0, book_id=book_of(day1))
    phone = app.test_client()
    assert cast(day1, [ids1[0]], code=codes[0], client=phone).headers["Location"].endswith("/thanks")
    assert cast(day2, [ids2[0]], code=codes[0], client=phone).headers["Location"].endswith("/thanks")
    # but still only once per poll, from any browser
    assert not cast(day2, [ids2[1]], code=codes[0]).headers["Location"].endswith("/thanks")
    assert counted(day1) == 1 and counted(day2) == 1


def test_code_from_another_book_is_rejected():
    a, ids_a, codes_a = make_poll()
    b, ids_b, _ = make_poll()          # its own book
    assert not cast(b, [ids_b[0]], code=codes_a[0]).headers["Location"].endswith("/thanks")


def test_slip_link_goes_to_the_open_poll_of_its_book():
    day1, _, codes = make_poll(open_=False)
    day2, _, _ = make_poll(codes=0, book_id=book_of(day1))
    r = app.test_client().get(f"/v/{codes[0]}")
    assert r.headers["Location"].endswith(f"/poll/{day2}?code={codes[0]}")
    with app.app_context():
        db.session.get(Poll, day2).is_open = False; db.session.commit()
    html = app.test_client().get(f"/v/{codes[0]}").get_data(as_text=True)
    assert "isn't open right now" in html


def test_codes_can_be_made_before_films():
    c = admin_client()
    r = c.post("/admin/books/create", data={"name": "Cinema 002", "count": "25",
                                            "csrf_token": csrf_from(c, "/admin/books")})
    assert r.status_code == 302
    with app.app_context():
        book = CodeBook.query.filter_by(name="Cinema 002").first()
        assert BallotCode.query.filter_by(book_id=book.id).count() == 25
    tok = csrf_from(c, "/admin")
    c.post("/admin/polls/create", data={"name": "Cinema 002 Best of", "require_code": "1",
                                        "book": str(book.id), "csrf_token": tok})
    with app.app_context():
        assert Poll.query.filter_by(name="Cinema 002 Best of").first().book_id == book.id


def test_room_pin_required_before_voting():
    pid, ids, codes = make_poll(require_pin=True)
    phone = app.test_client()
    html = phone.get(f"/poll/{pid}?code={codes[0]}").get_data(as_text=True)
    assert "Room PIN" in html and 'id="ballot-form"' not in html
    # posting without the PIN is refused
    tok = csrf_from(phone, "/admin/login")
    r = phone.post(f"/poll/{pid}/vote", data={"ranking": json.dumps([ids[0]]), "csrf_token": tok, "code": codes[0]})
    assert not r.headers["Location"].endswith("/thanks")
    assert "the room PIN. Check the number" in phone.get(f"/poll/{pid}?code={codes[0]}&pin=1111").get_data(as_text=True)
    html = phone.get(f"/poll/{pid}?code={codes[0]}&pin=4321").get_data(as_text=True)
    assert 'id="ballot-form"' in html
    tok = re.search(r'name="csrf_token" value="([^"]+)"', html).group(1)
    r = phone.post(f"/poll/{pid}/vote", data={"ranking": json.dumps([ids[0]]), "csrf_token": tok, "code": codes[0]})
    assert r.headers["Location"].endswith("/thanks")


def test_reopening_makes_a_new_pin():
    c = admin_client()
    pid, ids, codes = make_poll(require_pin=True, open_=False)
    tok = csrf_from(c, f"/admin/polls/{pid}")
    c.post(f"/admin/polls/{pid}/open", data={"csrf_token": tok})
    with app.app_context():
        first = db.session.get(Poll, pid).room_pin
    assert first and len(first) == 4
    c.post(f"/admin/polls/{pid}/close", data={"csrf_token": tok})
    pins = set()
    for _ in range(5):
        c.post(f"/admin/polls/{pid}/open", data={"csrf_token": tok})
        with app.app_context():
            pins.add(db.session.get(Poll, pid).room_pin)
        c.post(f"/admin/polls/{pid}/close", data={"csrf_token": tok})
    assert len(pins | {first}) > 1


def test_import_top_three_from_class_polls():
    c = admin_client()
    cls, ids, codes = make_poll(films=("A", "B", "C", "D"), codes=6)
    for rk in ([ids[0]], [ids[0]], [ids[0]], [ids[1]], [ids[1]], [ids[2]]):
        cast(cls, rk, code=codes.pop())
    with app.app_context():
        db.session.get(Poll, cls).is_open = False; db.session.commit()
    final, _, _ = make_poll(films=(), codes=0, open_=False)
    tok = csrf_from(c, f"/admin/polls/{final}")
    c.post(f"/admin/polls/{final}/import", data={"source": str(cls), "top": "3", "csrf_token": tok})
    with app.app_context():
        got = Film.query.filter_by(poll_id=final).order_by(Film.sort_order).all()
        assert [f.title for f in got] == ["A", "B", "C"]
        assert got[0].source.startswith("1st place") and got[0].student == "S0"
    # running it again adds nothing
    c.post(f"/admin/polls/{final}/import", data={"source": str(cls), "top": "3", "csrf_token": tok})
    with app.app_context():
        assert Film.query.filter_by(poll_id=final).count() == 3


def test_import_refuses_open_poll():
    c = admin_client()
    cls, ids, codes = make_poll()
    cast(cls, [ids[0]], code=codes[0])
    final, _, _ = make_poll(films=(), codes=0, open_=False)
    c.post(f"/admin/polls/{final}/import", data={"source": str(cls), "csrf_token": csrf_from(c, f"/admin/polls/{final}")})
    with app.app_context():
        assert Film.query.filter_by(poll_id=final).count() == 0


def test_code_book_pages_render():
    c = admin_client()
    pid, ids, codes = make_poll()
    assert "Test codes" in c.get("/admin/books").get_data(as_text=True)
    assert "Polls using this book" in c.get(f"/admin/books/{book_of(pid)}").get_data(as_text=True)
    assert "Room PIN" in c.get(f"/admin/polls/{pid}").get_data(as_text=True)


def test_create_open_poll_needs_no_codes():
    c = admin_client()
    tok = csrf_from(c, "/admin")
    c.post("/admin/polls/create", data={"name": "Cinema 001 class vote", "require_code": "0", "csrf_token": tok})
    with app.app_context():
        p = Poll.query.filter_by(name="Cinema 001 class vote").first()
        assert not p.require_code and p.book_id is None
        film = Film(poll_id=p.id, title="Only film", student="S")
        db.session.add(film); db.session.commit()
        pid, fid = p.id, film.id
    r = c.post(f"/admin/polls/{pid}/open", data={"csrf_token": tok})
    with app.app_context():
        assert db.session.get(Poll, pid).is_open
    assert cast(pid, [fid]).headers["Location"].endswith("/thanks")
    assert counted(pid) == 1


def test_mode_switch_sets_mode_and_is_locked_while_open():
    c = admin_client()
    pid, ids, _ = make_poll(require_code=False, codes=0, open_=False)
    tok = csrf_from(c, f"/admin/polls/{pid}")
    for _ in range(2):   # setting the same mode twice is not a toggle
        c.post(f"/admin/polls/{pid}/codes/require", data={"mode": "codes", "csrf_token": tok})
    with app.app_context():
        p = db.session.get(Poll, pid)
        assert p.require_code and p.book_id
    c.post(f"/admin/polls/{pid}/codes/require", data={"mode": "open", "csrf_token": tok})
    with app.app_context():
        p = db.session.get(Poll, pid)
        assert not p.require_code
        p.is_open = True; db.session.commit()
    c.post(f"/admin/polls/{pid}/codes/require", data={"mode": "codes", "csrf_token": tok})
    with app.app_context():
        assert not db.session.get(Poll, pid).require_code


def test_voting_screen_shows_poll_qr_and_pin():
    c = admin_client()
    pid, ids, _ = make_poll(require_code=False, codes=0, require_pin=True)
    html = c.get(f"/admin/polls/{pid}/show", follow_redirects=True).get_data(as_text=True)
    assert f'/poll/{pid}"' in html and "4321" in html and "One ballot per phone" not in html
    assert c.get(f"/admin/polls/{pid}/pin/show").headers["Location"].endswith(f"/admin/polls/{pid}/show")
    # students can't see the PIN screen
    assert app.test_client().get(f"/admin/polls/{pid}/show").status_code == 302


def test_scripted_flood_never_blocks_a_valid_code_or_pin():
    # Round 4 F1: 1001 wrong codes from new sessions on one IP, then a real slip and the PIN still work.
    pid, ids, codes = make_poll(require_pin=True)
    for i in range(1001):
        app.test_client().get(f"/poll/{pid}?code=ZZ{i:04d}")
    phone = app.test_client()
    html = phone.get(f"/poll/{pid}?code={codes[0]}&pin=4321").get_data(as_text=True)
    assert 'id="ballot-form"' in html
    tok = re.search(r'name="csrf_token" value="([^"]+)"', html).group(1)
    r = phone.post(f"/poll/{pid}/vote", data={"ranking": json.dumps([ids[0]]), "csrf_token": tok, "code": codes[0]})
    assert r.headers["Location"].endswith("/thanks")
    assert "Too many wrong" in app.test_client().get(f"/poll/{pid}?code=ZZZZZZ").get_data(as_text=True)


def test_clear_lockouts():
    c = admin_client()
    pid, ids, codes = make_poll()
    for i in range(1001):
        app.test_client().get(f"/poll/{pid}?code=ZZ{i:04d}")
    tok = csrf_from(c, f"/admin/polls/{pid}")
    c.post(f"/admin/polls/{pid}/lockouts/clear", data={"csrf_token": tok})
    assert "valid for this poll" in app.test_client().get(f"/poll/{pid}?code=ZZZZZZ").get_data(as_text=True)


def test_slip_page_says_the_same_for_any_code_when_nothing_is_open():
    pid, ids, codes = make_poll(open_=False)
    real = app.test_client().get(f"/v/{codes[0]}").get_data(as_text=True)
    fake = app.test_client().get("/v/ZZZZZZ").get_data(as_text=True)
    assert "Keep your slip" in real and "Keep your slip" in fake


def test_organizer_laptop_logs_in_during_a_password_flood():
    # Round 4 F4
    laptop = admin_client()                       # has logged in before
    tok = csrf_from(laptop, f"/admin")
    laptop.post("/admin/logout", data={"csrf_token": tok})
    for _ in range(101):
        c = app.test_client()
        c.post("/admin/login", data={"password": "nope", "csrf_token": csrf_from(c, "/admin/login")})
    stranger = app.test_client()
    r = stranger.post("/admin/login", data={"password": PW, "csrf_token": csrf_from(stranger, "/admin/login")})
    assert r.status_code == 429
    r = laptop.post("/admin/login", data={"password": PW, "csrf_token": csrf_from(laptop, "/admin/login")})
    assert r.status_code == 302 and r.headers["Location"].endswith("/admin")


def test_pin_toggle_locked_while_open():
    c = admin_client()
    pid, ids, codes = make_poll(require_pin=True)
    tok = csrf_from(c, f"/admin/polls/{pid}")
    c.post(f"/admin/polls/{pid}/pin", data={"csrf_token": tok})
    with app.app_context():
        p = db.session.get(Poll, pid)
        assert p.require_pin and p.room_pin == "4321"


def test_voting_screen_says_closed_after_close():
    c = admin_client()
    pid, ids, codes = make_poll(require_code=False, codes=0, open_=False)
    assert "Voting opens soon" in c.get(f"/admin/polls/{pid}/show", follow_redirects=True).get_data(as_text=True)
    tok = csrf_from(c, f"/admin/polls/{pid}")
    c.post(f"/admin/polls/{pid}/open", data={"csrf_token": tok})
    c.post(f"/admin/polls/{pid}/close", data={"csrf_token": tok})
    assert "Voting is closed" in c.get(f"/admin/polls/{pid}/show", follow_redirects=True).get_data(as_text=True)


def test_reimport_updates_places_after_voids():
    # Round 4 F5
    c = admin_client()
    cls, ids, codes = make_poll(films=("A", "B", "C", "D"), codes=8)
    for rk in ([ids[0]], [ids[0]], [ids[0]], [ids[1]], [ids[1]], [ids[2]], [ids[3]], [ids[3]]):
        cast(cls, rk, code=codes.pop())
    with app.app_context():
        db.session.get(Poll, cls).is_open = False; db.session.commit()
    fin, _, _ = make_poll(films=(), codes=0, open_=False)
    tok = csrf_from(c, f"/admin/polls/{fin}")
    c.post(f"/admin/polls/{fin}/import", data={"source": str(cls), "top": "2", "csrf_token": tok})
    with app.app_context():
        assert sorted(f.title for f in Film.query.filter_by(poll_id=fin)) == ["A", "B"] or \
               sorted(f.title for f in Film.query.filter_by(poll_id=fin)) == ["A", "D"]
        # void every ballot for A: A drops out
        for b in Ballot.query.filter_by(poll_id=cls).all():
            if json.loads(b.ranking) == [ids[0]]:
                b.voided = True
        db.session.commit()
    r = c.post(f"/admin/polls/{fin}/import", data={"source": str(cls), "top": "2", "csrf_token": tok},
               follow_redirects=True)
    html = r.get_data(as_text=True)
    assert "No longer in the top 2" in html and "A" in html
    with app.app_context():
        titles = [f.title for f in Film.query.filter_by(poll_id=fin)]
        assert len(titles) == len(set(titles)) == 3          # B and D now, A listed as dropped
        b = Film.query.filter_by(poll_id=fin, title="B").first()
        assert b.source.endswith("place, Test")


def test_import_says_when_a_poll_has_fewer_placed():
    c = admin_client()
    cls, ids, codes = make_poll(films=("A", "B"), codes=2)
    cast(cls, [ids[0]], code=codes[0])
    with app.app_context():
        db.session.get(Poll, cls).is_open = False; db.session.commit()
    fin, _, _ = make_poll(films=(), codes=0, open_=False)
    tok = csrf_from(c, f"/admin/polls/{fin}")
    html = c.post(f"/admin/polls/{fin}/import", data={"source": str(cls), "top": "3", "csrf_token": tok},
                  follow_redirects=True).get_data(as_text=True)
    assert "has only" in html


def test_void_ballots_without_a_code_after_switching_to_guarded():
    # Round 4 F3
    c = admin_client()
    pid, ids, _ = make_poll(require_code=False, codes=0)
    for _ in range(5):
        cast(pid, [ids[0]])
    tok = csrf_from(c, f"/admin/polls/{pid}")
    c.post(f"/admin/polls/{pid}/close", data={"csrf_token": tok})
    c.post(f"/admin/polls/{pid}/codes/require", data={"mode": "codes", "csrf_token": tok})
    assert "without a code" in c.get(f"/admin/polls/{pid}").get_data(as_text=True)
    c.post(f"/admin/polls/{pid}/ballots/void-bulk", data={"nocode": "1", "csrf_token": tok})
    assert counted(pid) == 0


def test_void_one_minute():
    c = admin_client()
    pid, ids, _ = make_poll(require_code=False, codes=0)
    for _ in range(4):
        cast(pid, [ids[0]])
    with app.app_context():
        minute = rcv.local_time(Ballot.query.filter_by(poll_id=pid).first().submitted_at).strftime("%Y-%m-%dT%H:%M")
    tok = csrf_from(c, f"/admin/polls/{pid}")
    c.post(f"/admin/polls/{pid}/ballots/void-bulk", data={"minute": minute, "csrf_token": tok})
    assert counted(pid) <= 1     # a test running across a minute boundary may leave one


def scan_poll(require_code=False, codes=0):
    pid, ids, made = make_poll(require_code=require_code, codes=codes)
    with app.app_context():
        p = db.session.get(Poll, pid)
        p.require_scan, p.room_key = True, "k1"
        db.session.commit()
    return pid, ids, made


def screen_link(pid, now=None):
    with app.app_context():
        p = db.session.get(Poll, pid)
        return f"/in/{pid}/{rcv.scan_token(p, now)}"


def test_scan_required_and_copied_link_does_not_vote():
    pid, ids, _ = scan_poll()
    friend = app.test_client()                         # got /poll/<id> from a group chat
    assert "Scan the QR on the screen" in friend.get(f"/poll/{pid}").get_data(as_text=True)
    assert not cast(pid, [ids[0]], client=friend).headers["Location"].endswith("/thanks")
    phone = app.test_client()
    r = phone.get(screen_link(pid))
    assert r.headers["Location"].endswith(f"/poll/{pid}")      # clean link, no token
    assert cast(pid, [ids[0]], client=phone).headers["Location"].endswith("/thanks")
    assert counted(pid) == 1


def test_old_screen_qr_expires():
    import time as _t
    pid, ids, _ = scan_poll()
    stale = screen_link(pid, now=_t.time() - rcv.SCAN_STEP * rcv.SCAN_STEPS - 1)
    phone = app.test_client()
    assert "scan=expired" in phone.get(stale).headers["Location"]
    assert "expired" in phone.get(f"/poll/{pid}?scan=expired").get_data(as_text=True)
    assert not cast(pid, [ids[0]], client=phone).headers["Location"].endswith("/thanks")
    forged = f"/in/{pid}/{int(_t.time() // rcv.SCAN_STEP)}-000000000000"
    assert "scan=expired" in app.test_client().get(forged).headers["Location"]


def test_reopening_needs_a_new_scan():
    c = admin_client()
    pid, ids, _ = scan_poll()
    phone = app.test_client()
    phone.get(screen_link(pid))
    tok = csrf_from(c, f"/admin/polls/{pid}")
    c.post(f"/admin/polls/{pid}/close", data={"csrf_token": tok})
    c.post(f"/admin/polls/{pid}/open", data={"csrf_token": tok})
    assert "Scan the QR on the screen" in phone.get(f"/poll/{pid}").get_data(as_text=True)


def test_slip_then_screen_keeps_the_code():
    pid, ids, codes = scan_poll(require_code=True, codes=3)
    phone = app.test_client()
    html = phone.get(f"/poll/{pid}?code={codes[0]}").get_data(as_text=True)
    assert "Now scan the QR on the screen" in html
    r = phone.get(screen_link(pid))
    assert f"code={codes[0]}" in r.headers["Location"]
    assert cast(pid, [ids[0]], code=codes[0], client=phone).headers["Location"].endswith("/thanks")


def test_voting_screen_shows_rotating_link_and_room_setting():
    c = admin_client()
    pid, ids, _ = scan_poll()
    html = c.get(f"/admin/polls/{pid}/show", follow_redirects=True).get_data(as_text=True)
    assert f"/in/{pid}/" in html and "stops working within a minute" in html
    with app.app_context():
        db.session.get(Poll, pid).is_open = False; db.session.commit()
    tok = csrf_from(c, f"/admin/polls/{pid}")
    c.post(f"/admin/polls/{pid}/room", data={"mode": "pin", "csrf_token": tok})
    with app.app_context():
        p = db.session.get(Poll, pid)
        assert p.require_pin and not p.require_scan


def test_screen_keeps_working_after_admin_logout():
    # Round 5 F1: the projector has its own signed link
    c = admin_client()
    pid, ids, _ = scan_poll()
    screen = c.get(f"/admin/polls/{pid}/show").headers["Location"]
    assert "/screen/" in screen
    tok = csrf_from(c, f"/admin/polls/{pid}")
    c.post("/admin/logout", data={"csrf_token": tok})
    html = c.get(screen).get_data(as_text=True)
    assert f"/in/{pid}/" in html and "lost its connection" in html
    assert app.test_client().get("/screen/forged-token").status_code == 404


def test_door_code_lets_one_student_in_once():
    # Round 5 F2, round 6 F1: single use, 2 minutes, made by the organizer
    c = admin_client()
    pid, ids, _ = scan_poll()
    tok = csrf_from(c, f"/admin/polls/{pid}")
    c.post(f"/admin/polls/{pid}/door/new", data={"csrf_token": tok})
    with app.app_context():
        code = db.session.get(Poll, pid).door_code
    assert code and code in c.get(f"/admin/polls/{pid}").get_data(as_text=True)
    assert code not in c.get(f"/admin/polls/{pid}/show", follow_redirects=True).get_data(as_text=True)
    phone = app.test_client()
    assert "works once" in phone.get(f"/poll/{pid}?door=ZZZZZZ").get_data(as_text=True)
    r = phone.get(f"/poll/{pid}?door={code}")
    assert r.headers["Location"].endswith(f"/poll/{pid}")       # door code not left in the address bar
    assert cast(pid, [ids[0]], client=phone).headers["Location"].endswith("/thanks")
    # the same code read aloud or posted in a chat does nothing more
    friend = app.test_client()
    assert "works once" in friend.get(f"/poll/{pid}?door={code}").get_data(as_text=True)
    assert not cast(pid, [ids[0]], client=friend).headers["Location"].endswith("/thanks")
    # an expired code doesn't work
    c.post(f"/admin/polls/{pid}/door/new", data={"csrf_token": tok})
    with app.app_context():
        p = db.session.get(Poll, pid)
        p.door_expires = rcv.datetime.utcnow() - rcv.timedelta(seconds=1); code2 = p.door_code
        db.session.commit()
    assert "works once" in app.test_client().get(f"/poll/{pid}?door={code2}").get_data(as_text=True)


def test_ballots_grouped_by_qr_and_voidable():
    # Round 6 F2: one forwarded /in/ link, many browsers
    c = admin_client()
    pid, ids, _ = scan_poll()
    link = screen_link(pid)
    for _ in range(6):
        jar = app.test_client()
        jar.get(link)
        cast(pid, [ids[0]], client=jar)
    assert counted(pid) == 6
    html = c.get(f"/admin/polls/{pid}").get_data(as_text=True)
    assert ": 6</span>" in html
    via = link.rsplit("/", 1)[1].split("-")[0]
    tok = csrf_from(c, f"/admin/polls/{pid}")
    c.post(f"/admin/polls/{pid}/ballots/void-bulk", data={"via": via, "csrf_token": tok})
    assert counted(pid) == 0


def test_new_screen_link_kills_the_old_one():
    # Round 6 F3
    c = admin_client()
    pid, ids, _ = scan_poll()
    old = c.get(f"/admin/polls/{pid}/show").headers["Location"]
    assert app.test_client().get(old).status_code == 200
    tok = csrf_from(c, f"/admin/polls/{pid}")
    c.post(f"/admin/polls/{pid}/screen/new", data={"csrf_token": tok})
    assert app.test_client().get(old).status_code == 404
    assert app.test_client().get(c.get(f"/admin/polls/{pid}/show").headers["Location"]).status_code == 200


def test_back_after_open_vote_shows_receipt():
    pid, ids, _ = make_poll(require_code=False, codes=0)
    phone = app.test_client()
    cast(pid, [ids[0]], client=phone)
    assert "receipt" in phone.get(f"/poll/{pid}").get_data(as_text=True).lower()


def test_one_scan_sends_one_ballot_in_open_mode():
    # Round 5 F3: replaying one scanned session cookie from fresh cookie jars
    pid, ids, _ = scan_poll()
    phone = app.test_client()
    phone.get(screen_link(pid))
    tok = csrf_from(phone, f"/poll/{pid}")
    saved = phone.get_cookie("session").value
    landed = 0
    for _ in range(5):
        jar = app.test_client()
        jar.set_cookie("session", saved)
        r = jar.post(f"/poll/{pid}/vote", data={"ranking": json.dumps([ids[0]]), "csrf_token": tok})
        landed += r.headers["Location"].endswith("/thanks")
    assert landed == 1 and counted(pid) == 1


def test_wifi_wide_lockout_says_wifi_not_phone():
    pid, ids, codes = make_poll()
    for i in range(1001):
        app.test_client().get(f"/poll/{pid}?code=ZZ{i:04d}")
    html = app.test_client().get(f"/poll/{pid}?code=ZZZZZZ").get_data(as_text=True)
    assert "on this WiFi" in html and "from this phone" not in html
