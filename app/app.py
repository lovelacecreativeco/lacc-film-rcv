import os
import re
import csv
import hmac
from itsdangerous import URLSafeTimedSerializer, BadSignature
import json
import time
import uuid
import io
import secrets
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from functools import wraps

from flask import (
    Flask, render_template, request, redirect, url_for,
    session, flash, make_response, abort
)
from flask_sqlalchemy import SQLAlchemy
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError
from werkzeug.middleware.proxy_fix import ProxyFix

from tally import sequential_placements, validate_ranking


# ── Config ────────────────────────────────────────────────────────────────────
# The app refuses to start with a missing or publicly known secret. A forgotten
# env var must never mean "admin123" or a session key anyone can forge.

KNOWN_DEFAULT_SECRETS   = {"", "change-me-in-production", "change-me-in-prod",
                           "change-me-to-something-random", "dev", "secret"}
KNOWN_DEFAULT_PASSWORDS = {"", "admin", "admin123", "password",
                           "your-admin-password-here"}

SECRET_KEY     = os.environ.get("SECRET_KEY", "")
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "")
ALLOW_INSECURE = os.environ.get("ALLOW_INSECURE_DEFAULTS") == "1"   # local dev / tests only

if not ALLOW_INSECURE:
    if SECRET_KEY in KNOWN_DEFAULT_SECRETS or len(SECRET_KEY) < 16:
        raise RuntimeError("SECRET_KEY is missing, too short or a known default. "
                           "Generate one: python3 -c \"import secrets; print(secrets.token_hex(32))\"")
    if ADMIN_PASSWORD in KNOWN_DEFAULT_PASSWORDS or len(ADMIN_PASSWORD) < 10:
        raise RuntimeError("ADMIN_PASSWORD is missing, shorter than 10 characters or a known default.")

COOKIE_SECURE = os.environ.get("COOKIE_SECURE", "1") == "1"   # set 0 only for plain-http local dev

app = Flask(__name__)
app.secret_key = SECRET_KEY or "insecure-local-dev-key"
app.config.update(
    SQLALCHEMY_DATABASE_URI=os.environ.get("DATABASE_URL", "postgresql://rcv:rcvpass@db:5432/rcvdb"),
    SQLALCHEMY_TRACK_MODIFICATIONS=False,
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=COOKIE_SECURE,
    MAX_CONTENT_LENGTH=2 * 1024 * 1024,
    PERMANENT_SESSION_LIFETIME=12 * 3600,
)

# Behind Nginx Proxy Manager (one proxy hop). Set TRUSTED_PROXIES=0 if the app
# is exposed directly, otherwise clients could fake their IP.
_proxies = int(os.environ.get("TRUSTED_PROXIES", "1"))
if _proxies > 0:
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=_proxies, x_proto=_proxies, x_host=_proxies)

COOKIE_PREFIX  = "rcv_voter_"          # + poll_id  =>  rcv_voter_3
COOKIE_MAX_AGE = int(os.environ.get("COOKIE_MAX_AGE_DAYS", 365)) * 86400

# Ballot codes: no 0/O, 1/I/L, so they read cleanly off a paper slip.
CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
CODE_LENGTH   = 6
MAX_CODES_PER_BATCH = 1000

# Times are stored in UTC and shown to the admin in local time.
try:
    DISPLAY_TZ = ZoneInfo(os.environ.get("DISPLAY_TZ", "America/Los_Angeles"))
except Exception:
    DISPLAY_TZ = timezone.utc


def local_time(dt):
    return dt.replace(tzinfo=timezone.utc).astimezone(DISPLAY_TZ)

db = SQLAlchemy(app)


# ── Class color map ───────────────────────────────────────────────────────────
# Keyed by the normalized class number (upper, no spaces).
CLASS_COLORS = {
    "CINEMA002": {"bg": "#1a3a1a", "text": "#6fcf6f", "border": "#4caf50"},
    "CINEMA010": {"bg": "#1a2a3a", "text": "#6fb3cf", "border": "#4090c0"},
    "CINEMA012": {"bg": "#2a1a3a", "text": "#b36fcf", "border": "#9040c0"},
    "CINEMA033": {"bg": "#3a2a1a", "text": "#cfac6f", "border": "#c09040"},
}
CLASS_LABELS = {
    "CINEMA002": "Cinema 002",
    "CINEMA010": "Cinema 010",
    "CINEMA012": "Cinema 012",
    "CINEMA033": "Cinema 033",
}
# Any other class number gets this fallback
CLASS_FALLBACK = {"bg": "#1a1a2e", "text": "#8888cc", "border": "#5555aa"}


def class_style(raw_class: str):
    """Return (label, color_dict) for a raw class string."""
    if not raw_class:
        return None, None
    key = raw_class.upper().replace(" ", "").replace("-", "")
    label  = CLASS_LABELS.get(key, raw_class)
    colors = CLASS_COLORS.get(key, CLASS_FALLBACK)
    return label, colors


# ── Models ────────────────────────────────────────────────────────────────────

class Poll(db.Model):
    id              = db.Column(db.Integer, primary_key=True)
    name            = db.Column(db.String(200), nullable=False)
    description     = db.Column(db.Text, default="")
    is_open         = db.Column(db.Boolean, default=False)
    results_visible = db.Column(db.Boolean, default=False)
    require_code    = db.Column(db.Boolean, default=True, nullable=False)
    shuffle         = db.Column(db.Boolean, default=True, nullable=False)   # random film order per ballot
    closed_at       = db.Column(db.DateTime, nullable=True)
    book_id         = db.Column(db.Integer, db.ForeignKey("code_book.id"), nullable=True)
    require_pin     = db.Column(db.Boolean, default=False, nullable=False)
    room_pin        = db.Column(db.String(8), nullable=True)    # new random PIN each time it opens
    require_scan    = db.Column(db.Boolean, default=False, nullable=False)  # must scan the changing screen QR
    room_key        = db.Column(db.String(32), nullable=True)   # new each time it opens; signs the screen QR
    door_code       = db.Column(db.String(16), nullable=True)   # single-use code for one student who can't scan
    door_expires    = db.Column(db.DateTime, nullable=True)
    screen_key      = db.Column(db.String(32), nullable=True)   # in the projector's link; "New screen link" changes it
    top_n           = db.Column(db.Integer, default=5)
    created_at      = db.Column(db.DateTime, default=datetime.utcnow)
    films           = db.relationship("Film",       backref="poll", lazy=True, cascade="all, delete-orphan")
    ballots         = db.relationship("Ballot",     backref="poll", lazy=True, cascade="all, delete-orphan")
    book            = db.relationship("CodeBook", backref="polls")


class Film(db.Model):
    id         = db.Column(db.Integer, primary_key=True)
    poll_id    = db.Column(db.Integer, db.ForeignKey("poll.id"), nullable=False)
    title      = db.Column(db.String(200), nullable=False)
    student    = db.Column(db.String(200), default="")
    genre      = db.Column(db.String(100), default="")
    semester   = db.Column(db.String(50),  default="")
    class_num  = db.Column(db.String(50),  default="")
    professor  = db.Column(db.String(100), default="")
    sort_order = db.Column(db.Integer,     default=0)   # preserves CSV upload order
    source     = db.Column(db.String(300), default="")  # e.g. "1st place, Cinema 002 Best of Semester"
    source_poll_id = db.Column(db.Integer)                 # set on films brought in by Import winners
    source_film_id = db.Column(db.Integer)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)


class CodeBook(db.Model):
    """A named stack of ballot codes, e.g. "Fall 2026 Showcase audience".
    Any number of polls can use one book; each code votes once per poll."""
    id         = db.Column(db.Integer, primary_key=True)
    name       = db.Column(db.String(200), nullable=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    codes      = db.relationship("BallotCode", backref="book", lazy=True, cascade="all, delete-orphan")


class BallotCode(db.Model):
    """One slip. Votes at most once in each poll that uses its book."""
    id         = db.Column(db.Integer, primary_key=True)
    book_id    = db.Column(db.Integer, db.ForeignKey("code_book.id"), nullable=False)
    code       = db.Column(db.String(16), nullable=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    printed_at = db.Column(db.DateTime, nullable=True)
    __table_args__ = (db.UniqueConstraint("book_id", "code"),)


class CodeUse(db.Model):
    """A code in one poll: when its ballot was first opened, and when it voted."""
    id         = db.Column(db.Integer, primary_key=True)
    code_id    = db.Column(db.Integer, db.ForeignKey("ballot_code.id"), nullable=False)
    poll_id    = db.Column(db.Integer, db.ForeignKey("poll.id"), nullable=False)
    opened_at  = db.Column(db.DateTime, nullable=True)
    used_at    = db.Column(db.DateTime, nullable=True)
    __table_args__ = (db.UniqueConstraint("code_id", "poll_id"),)


class Ballot(db.Model):
    id           = db.Column(db.Integer, primary_key=True)
    poll_id      = db.Column(db.Integer, db.ForeignKey("poll.id"), nullable=False)
    voter_token  = db.Column(db.String(64), nullable=False)
    ranking      = db.Column(db.Text, nullable=False)   # JSON list of film IDs
    submitted_at = db.Column(db.DateTime, default=datetime.utcnow)
    code_id      = db.Column(db.Integer, db.ForeignKey("ballot_code.id"), nullable=True)
    device_id    = db.Column(db.String(64), nullable=True)   # random per-browser id, see device_id()
    voided       = db.Column(db.Boolean, default=False, nullable=False)
    voided_at    = db.Column(db.DateTime, nullable=True)
    scan_nonce   = db.Column(db.String(32), nullable=True)   # Open + scan: one ballot per scan of the screen
    code         = db.relationship("BallotCode")
    __table_args__ = (db.UniqueConstraint("poll_id", "voter_token"),)   # uq_ballot_scan: see upgrade_schema


# ── Schema upgrade ────────────────────────────────────────────────────────────
# db.create_all() adds new tables but never new columns. These ALTERs bring an
# existing database (last semester's) up to date on start, once, idempotently.

_COLUMN_UPGRADES = [
    # existing polls keep the old cookie-only behaviour until the admin turns codes on
    ("poll",   "require_code", "BOOLEAN NOT NULL DEFAULT FALSE"),
    ("poll",   "shuffle",      "BOOLEAN NOT NULL DEFAULT FALSE"),
    ("poll",   "closed_at",    "TIMESTAMP"),
    ("poll",   "book_id",      "INTEGER"),
    ("poll",   "require_pin",  "BOOLEAN NOT NULL DEFAULT FALSE"),
    ("poll",   "room_pin",     "VARCHAR(8)"),
    ("poll",   "require_scan", "BOOLEAN NOT NULL DEFAULT FALSE"),
    ("poll",   "room_key",     "VARCHAR(32)"),
    ("ballot", "scan_nonce",   "VARCHAR(32)"),
    ("poll",   "door_code",    "VARCHAR(16)"),
    ("poll",   "door_expires", "TIMESTAMP"),
    ("poll",   "screen_key",   "VARCHAR(32)"),
    ("film",   "source",       "VARCHAR(300) DEFAULT ''"),
    ("film",   "source_poll_id", "INTEGER"),
    ("film",   "source_film_id", "INTEGER"),
    ("ballot", "code_id",      "INTEGER"),
    ("ballot", "device_id",    "VARCHAR(64)"),
    ("ballot", "voided",       "BOOLEAN NOT NULL DEFAULT FALSE"),
    ("ballot", "voided_at",    "TIMESTAMP"),
]


def upgrade_schema():
    try:
        db.create_all()
    except Exception:
        db.session.rollback()
        db.create_all()          # another process created some tables first; finish the rest
    insp = inspect(db.engine)
    for table, column, ddl in _COLUMN_UPGRADES:
        if column in {c["name"] for c in insp.get_columns(table)}:
            continue
        try:
            with db.engine.begin() as conn:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}"))
        except Exception:
            # Another gunicorn worker added it first.
            insp = inspect(db.engine)
            if column not in {c["name"] for c in insp.get_columns(table)}:
                raise
    try:
        with db.engine.begin() as conn:
            conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS uq_ballot_scan ON ballot (poll_id, scan_nonce)"))
    except Exception:
        if "uq_ballot_scan" not in {i["name"] for i in inspect(db.engine).get_indexes("ballot")}:
            raise


# ── Security helpers ──────────────────────────────────────────────────────────

def csrf_token():
    tok = session.get("_csrf")
    if not tok:
        tok = session["_csrf"] = secrets.token_urlsafe(32)
    return tok


app.jinja_env.globals["csrf_token"] = csrf_token


@app.before_request
def check_csrf():
    if request.method != "POST":
        return
    sent = request.form.get("csrf_token", "")
    if not sent or not hmac.compare_digest(sent, session.get("_csrf", "")):
        abort(400, "This form expired. Go back, reload the page and try again.")


class RateLimiter:
    """Small in-process sliding window. Per gunicorn worker, which is enough here."""
    def __init__(self, limit, window_s):
        self.limit, self.window = limit, window_s
        self.hits = defaultdict(deque)

    def blocked(self, key):
        q, now = self.hits[key], time.monotonic()
        while q and now - q[0] > self.window:
            q.popleft()
        return len(q) >= self.limit

    def hit(self, key):
        self.hits[key].append(time.monotonic())


# School WiFi puts everyone behind one IP, so a limit must never refuse a right
# answer: a valid code, the right PIN, or the admin password from a laptop that
# has logged in before. The limits only refuse further WRONG guesses.
# Guessing is hopeless anyway: 31^6 = 887M codes, 10+ character admin password.
login_fail_session = RateLimiter(5, 600)
login_fail_ip      = RateLimiter(100, 600)
bad_code_session   = RateLimiter(10, 600)
bad_code_ip        = RateLimiter(1000, 600)
wrong_codes_seen   = defaultdict(int)       # poll_id -> wrong codes tried (since restart), shown to admin


def session_key():
    sid = session.get("_sid")
    if not sid:
        sid = session["_sid"] = secrets.token_urlsafe(12)
    return sid


def device_id():
    """Random per-browser id. Links ballots sent from one phone, never to a person.
    Kept in a cookie, and in the session until that cookie exists."""
    tok = request.cookies.get("rcv_device", "")
    if _UUID_RE.match(tok):
        return tok
    tok = session.get("_dev", "")
    if not _UUID_RE.match(tok):
        tok = session["_dev"] = str(uuid.uuid4())
    return tok


def code_guessing_blocked():
    return bad_code_session.blocked(session_key()) or bad_code_ip.blocked(client_ip())


def too_many_wrong(what="codes"):
    if bad_code_session.blocked(session_key()):
        return f"Too many wrong {what} from this phone. Wait a few minutes, or ask the organizer."
    return f"Too many wrong {what} on this WiFi. Check your slip and try again in a few minutes, or ask the organizer."


def note_wrong_code(poll_id):
    bad_code_session.hit(session_key())
    bad_code_ip.hit(client_ip())
    wrong_codes_seen[poll_id] += 1


def client_ip():
    return request.remote_addr or "?"


def normalize_code(raw):
    return re.sub(r"[^A-Z0-9]", "", (raw or "").upper())[:16]


def new_codes(book_id, count):
    # Unique across every book, so a slip's code alone says which book it is from.
    existing = {c for (c,) in db.session.query(BallotCode.code)}
    made = []
    while len(made) < count:
        c = "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))
        if c in existing:
            continue
        existing.add(c)
        made.append(BallotCode(book_id=book_id, code=c))
    db.session.add_all(made)
    return made


def find_code(poll, code):
    if not (code and poll.book_id):
        return None
    return BallotCode.query.filter_by(book_id=poll.book_id, code=code).first()


def code_use(poll_id, bc, create=False):
    use = CodeUse.query.filter_by(code_id=bc.id, poll_id=poll_id).first()
    if use is None and create:
        use = CodeUse(code_id=bc.id, poll_id=poll_id)
        db.session.add(use)
        try:
            db.session.commit()
        except IntegrityError:          # another request made it first
            db.session.rollback()
            use = CodeUse.query.filter_by(code_id=bc.id, poll_id=poll_id).first()
    return use


def book_stats(poll):
    """Counts for this poll's code book, as seen from this poll."""
    if not poll.book_id:
        return dict(total=0, used=0, printed=0, unprinted=0, on_ballot=0)
    q = BallotCode.query.filter_by(book_id=poll.book_id)
    used = CodeUse.query.filter(CodeUse.poll_id == poll.id, CodeUse.used_at.isnot(None)).count()
    recent = datetime.utcnow() - timedelta(minutes=15)
    on_ballot = CodeUse.query.filter(CodeUse.poll_id == poll.id, CodeUse.used_at.is_(None),
                                     CodeUse.opened_at >= recent).count()
    return dict(total=q.count(), used=used,
                printed=q.filter(BallotCode.printed_at.isnot(None)).count(),
                unprinted=q.filter(BallotCode.printed_at.is_(None)).count(),
                on_ballot=on_ballot)


def new_pin():
    return f"{secrets.randbelow(10000):04d}"


def pin_ok(poll):
    if not poll.require_pin:
        return True
    return bool(poll.room_pin) and session.get("pins", {}).get(str(poll.id)) == poll.room_pin


def accept_pin(poll, pin):
    pins = session.get("pins", {})
    pins[str(poll.id)] = pin
    session["pins"] = pins


# ── Room check: the QR on the voting screen changes every SCAN_STEP seconds. ──
# Scanning a fresh one marks this browser as in the room for this opening of the
# poll, then sends it to the plain ballot link. A copied link carries nothing,
# and a photo of the screen stops working within about a minute.
SCAN_STEP  = 20
SCAN_STEPS = 3          # a QR works for the step it was shown in and the next two


def _scan_sig(poll, step):
    msg = f"{poll.id}:{poll.room_key}:{step}".encode()
    return hmac.new(app.secret_key.encode(), msg, "sha256").hexdigest()[:12]


def scan_token(poll, now=None):
    step = int((now or time.time()) // SCAN_STEP)
    return f"{step}-{_scan_sig(poll, step)}"


def scan_token_valid(poll, token, now=None):
    if not poll.room_key:
        return False
    m = re.fullmatch(r"(\d{1,12})-([0-9a-f]{12})", token or "")
    if not m:
        return False
    step, now_step = int(m.group(1)), int((now or time.time()) // SCAN_STEP)
    return (0 <= now_step - step < SCAN_STEPS
            and hmac.compare_digest(m.group(2), _scan_sig(poll, step)))


def scan_ok(poll):
    if not poll.require_scan:
        return True
    mark = session.get("rooms", {}).get(str(poll.id))
    return bool(poll.room_key) and isinstance(mark, list) and mark[0] == poll.room_key


def scan_nonce(poll):
    mark = session.get("rooms", {}).get(str(poll.id))
    return mark[1] if isinstance(mark, list) and len(mark) > 1 else None


def mark_in_room(poll, via):
    """A fresh scan of QR `via` (its step number), or "door": in the room, with a
    new nonce, so in Open mode this browser sends at most one ballot. The nonce
    starts with `via`, so the admin can see how many ballots came from one QR."""
    rooms = session.get("rooms", {})
    rooms[str(poll.id)] = [poll.room_key, f"{via}.{secrets.token_hex(8)}"]
    session["rooms"] = rooms


DOOR_SECONDS = 120


def door_code_live(poll):
    if poll.door_code and poll.door_expires and poll.door_expires > datetime.utcnow():
        return poll.door_code
    return ""


def use_door_code(poll, typed):
    """Single use: the first student to type it gets in, and it's gone."""
    if not typed:
        return False
    used = (Poll.query.filter(Poll.id == poll.id, Poll.door_code == typed,
                              Poll.door_expires > datetime.utcnow())
            .update({"door_code": None, "door_expires": None}, synchronize_session=False))
    db.session.commit()
    return used == 1


def room_ok(poll):
    return pin_ok(poll) and scan_ok(poll)


_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def voter_cookie(poll_id):
    tok = request.cookies.get(cookie_name(poll_id), "")
    return tok if _UUID_RE.match(tok) else None


GRACE_SECONDS = 90   # ballots already on screen when the poll closes still count


def in_grace(poll, use):
    """A student who loaded the ballot before Close may still submit for a short while."""
    if poll.is_open:
        return True
    if not (poll.require_code and poll.closed_at and use and use.opened_at):
        return False
    return use.opened_at <= poll.closed_at and \
        (datetime.utcnow() - poll.closed_at).total_seconds() <= GRACE_SECONDS


def still_counting(poll):
    """Seconds left in the grace window after Close (0 when results are final)."""
    if poll.is_open or not poll.closed_at or not poll.require_code:
        return 0
    return max(0, int(GRACE_SECONDS - (datetime.utcnow() - poll.closed_at).total_seconds()))


def remember_receipt(poll_id, code, picks):
    receipts = session.get("receipts", {})
    mine = receipts.get(str(poll_id), [])
    mine = (mine + [{"code": code, "at": datetime.utcnow().isoformat(), "picks": picks}])[-5:]
    receipts[str(poll_id)] = mine
    session["receipts"] = receipts


def receipt_for(poll_id, code=None):
    mine = session.get("receipts", {}).get(str(poll_id), [])
    if code:
        mine = [r for r in mine if r["code"] == code]
    if not mine:
        return None
    r = dict(mine[-1])
    r["at"] = local_time(datetime.fromisoformat(r["at"]))
    return r


# ── Tally helpers ─────────────────────────────────────────────────────────────

def counted_rankings(poll_id):
    return [json.loads(b.ranking)
            for b in Ballot.query.filter_by(poll_id=poll_id, voided=False).all()]


def film_labels(films):
    """id -> label. Titles that appear more than once get the student name added."""
    seen = defaultdict(int)
    for f in films:
        seen[f.title.strip().lower()] += 1
    out = {}
    for f in films:
        dup = seen[f.title.strip().lower()] > 1
        out[f.id] = f"{f.title} ({f.student or 'film #' + str(f.id)})" if dup else f.title
    return out


def compute_results(poll, films):
    """Tally for display. Returns (placements, primary_rounds, winner_label)."""
    labels   = film_labels(films)
    students = {f.id: f.student or "" for f in films}
    titles   = {f.id: f.title for f in films}
    raw      = sequential_placements(counted_rankings(poll.id), [f.id for f in films],
                                     places=5, seed=poll.id)

    def show_round(rd):
        rows = [{
            "id": fid, "title": labels[fid], "count": cnt,
            "out": fid in rd["eliminated"], "win": fid == rd["winner"],
        } for fid, cnt in rd["counts"].items()]
        rows.sort(key=lambda r: (-r["count"], r["title"].lower()))
        return {
            "rows": rows, "exhausted": rd["exhausted"], "total": rd["total"],
            "eliminated": [labels[f] for f in rd["eliminated"]],
            "winner": labels[rd["winner"]] if rd["winner"] is not None else None,
            "note": rd["note"],
        }

    placements = [{
        "place": p["place"],
        "film_id": p["film_id"],
        "films": [labels[p["film_id"]]],
        # the label already names the student when two films share a title
        "students": [students[p["film_id"]] if labels[p["film_id"]] == titles[p["film_id"]] else ""],
        "rounds": [show_round(r) for r in p["rounds"]],
    } for p in raw]
    primary = placements[0]["rounds"] if placements else []
    winner  = placements[0]["films"][0] if placements else None
    return placements, primary, winner


# ── Helpers ───────────────────────────────────────────────────────────────────

def cookie_name(poll_id):
    return f"{COOKIE_PREFIX}{poll_id}"


def enrich_films(films):
    """Add .class_label, .class_colors, and .genre_list to each film object in-place."""
    for f in films:
        f.class_label, f.class_colors = class_style(f.class_num)
        # Parse comma-separated genres into a cleaned list, drop empties
        f.genre_list = [g.strip() for g in (f.genre or "").split(",") if g.strip()]
    return films


def shared_meta(films):
    """Fields that are the same on every film (e.g. one semester). Hidden on the ballot."""
    out = set()
    if len(films) > 1:
        for attr in ("class_label", "professor", "semester", "genre"):
            vals = {(getattr(f, attr) or "") for f in films}
            if len(vals) == 1:
                out.add(attr)
    return out


def poll_films(poll_id):
    return Film.query.filter_by(poll_id=poll_id).order_by(Film.sort_order, Film.id).all()


def refuse_while_open(poll, what):
    if poll.is_open:
        flash(f"Close the poll before {what}. Changing it mid-vote gives students different ballots.", "error")
        return redirect(url_for("admin_poll", poll_id=poll.id))
    return None


def closed_page(poll):
    closed_at = local_time(poll.closed_at) if poll.closed_at and not poll.is_open else None
    return render_template("closed.html", poll=poll, closed_at=closed_at)


# ── Public: poll listing ──────────────────────────────────────────────────────

@app.route("/")
def index():
    open_polls = Poll.query.filter_by(is_open=True).order_by(Poll.created_at.desc()).all()
    if len(open_polls) == 1:
        return redirect(url_for("ballot", poll_id=open_polls[0].id, **request.args.to_dict()))
    return render_template("index.html", polls=open_polls)


# ── Public: ballot ────────────────────────────────────────────────────────────

@app.route("/poll/<int:poll_id>")
def ballot(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    if not poll.is_open:
        if poll.results_visible:
            return redirect(url_for("public_results", poll_id=poll_id))
        mine = receipt_for(poll_id, normalize_code(request.args.get("code")) or None)
        if mine:
            return render_template("thank_you.html", poll=poll, receipt=mine)
        return closed_page(poll)

    token = voter_cookie(poll_id)
    voted_here = bool(token and Ballot.query.filter_by(poll_id=poll_id, voter_token=token).first())
    if voted_here and not poll.require_code and receipt_for(poll_id):
        return render_template("thank_you.html", poll=poll, receipt=receipt_for(poll_id))

    code, code_error, pin_error = "", None, None
    if poll.require_code:
        code = normalize_code(request.args.get("code"))
        if code:
            # Back button after voting: this phone used this code, so show the receipt.
            mine = receipt_for(poll_id, code)
            if mine:
                return render_template("thank_you.html", poll=poll, receipt=mine)
            bc = find_code(poll, code)
            use = code_use(poll_id, bc) if bc else None
            if bc is None and code_guessing_blocked():
                code_error = too_many_wrong()
                code = ""
            elif bc is None:
                note_wrong_code(poll_id)
                code_error = "That code isn't valid for this poll. Check it against your slip."
                code = ""
            elif use and use.used_at is not None:
                code_error = ("That code was already used to vote in this poll. Each code works once per poll. "
                              "If this is your slip and you didn't vote, tell the organizer.")
                code = ""

    if poll.require_pin and not pin_ok(poll):
        pin = re.sub(r"\D", "", request.args.get("pin", ""))[:8]
        if pin:
            if pin == poll.room_pin:
                accept_pin(poll, pin)
            elif code_guessing_blocked():
                pin_error = too_many_wrong("tries")
            else:
                note_wrong_code(poll_id)
                pin_error = "That isn't the room PIN. Check the number on the screen."

    door_error = None
    door = normalize_code(request.args.get("door"))
    if poll.require_scan and not scan_ok(poll) and door:
        if use_door_code(poll, door):
            mark_in_room(poll, "door")
            # Drop the door code from the address bar, so a copied link doesn't carry it.
            return redirect(url_for("ballot", poll_id=poll_id, code=code or None))
        elif code_guessing_blocked():
            door_error = too_many_wrong("tries")
        else:
            note_wrong_code(poll_id)
            door_error = ("That code isn't valid. Each code works once, for 2 minutes. "
                          "Ask the organizer for a new one.")
    need_scan = not scan_ok(poll)
    if need_scan and code:
        # Came from a slip: keep the code, so scanning the screen lands on the ballot.
        pending = session.get("pending_codes", {})
        pending[str(poll_id)] = code
        session["pending_codes"] = pending

    if code and room_ok(poll):
        use = code_use(poll_id, find_code(poll, code), create=True)
        if use.opened_at is None:
            use.opened_at = datetime.utcnow()
            db.session.commit()

    device_id()     # fix this phone's id now, so two racing submits share it
    films = enrich_films(poll_films(poll_id))
    return render_template(
        "ballot.html", poll=poll, films=films, top_n=poll.top_n,
        already_voted=voted_here and not poll.require_code,
        voted_here=voted_here, code=code, code_error=code_error,
        need_pin=not pin_ok(poll), pin_error=pin_error, need_scan=need_scan, door_error=door_error,
        scan_error=request.args.get("scan") == "expired",
        shared_meta=shared_meta(films),
    )


@app.route("/in/<int:poll_id>/<token>")
def scan_in(poll_id, token):
    """The link inside the changing QR on the voting screen."""
    poll = Poll.query.get_or_404(poll_id)
    if not poll.is_open:
        return redirect(url_for("ballot", poll_id=poll_id))
    if not scan_token_valid(poll, token):
        return redirect(url_for("ballot", poll_id=poll_id, scan="expired"))
    mark_in_room(poll, token.split("-", 1)[0])
    code = session.get("pending_codes", {}).get(str(poll_id))
    # Plain link from here on: copying the address bar shares nothing useful.
    return redirect(url_for("ballot", poll_id=poll_id, code=code or None))


@app.route("/v", defaults={"code": ""})
@app.route("/v/<code>")
def slip(code):
    """The link on every slip: finds the poll that is open for this code's book."""
    code = normalize_code(code or request.args.get("code"))
    if not code:
        return render_template("slip.html", code="", polls=[], error=None)
    bc = BallotCode.query.filter_by(code=code).first()
    polls = (Poll.query.filter_by(book_id=bc.book_id, is_open=True).order_by(Poll.created_at).all()
             if bc else [])
    if not polls and not Poll.query.filter_by(is_open=True, require_code=True).first():
        # Nothing to vote in: say the same for any code, so the slip page can't be
        # used to test made-up codes while no poll is open.
        return render_template("slip.html", code=code, polls=[], error=None)
    if bc is None:
        if code_guessing_blocked():
            return render_template("slip.html", code="", polls=[],
                                   error=too_many_wrong())
        note_wrong_code(0)
        return render_template("slip.html", code="", polls=[],
                               error="That code isn't valid. Check it against your slip.")
    if len(polls) == 1:
        return redirect(url_for("ballot", poll_id=polls[0].id, code=code))
    return render_template("slip.html", code=code, polls=polls, error=None)


# ── Public: results ───────────────────────────────────────────────────────────

@app.route("/poll/<int:poll_id>/results")
def public_results(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    # Never show a live tally: results are public only once the poll is closed.
    if poll.is_open or not poll.results_visible:
        return closed_page(poll)

    films = poll_films(poll_id)
    placements, rounds, winner = compute_results(poll, films)
    if request.args.get("show"):
        return render_template("results_show.html", poll=poll, placements=placements,
                               ballot_count=Ballot.query.filter_by(poll_id=poll_id, voided=False).count())
    return render_template(
        "public_results.html",
        poll=poll, rounds=rounds, winner=winner, placements=placements,
        ballot_count=Ballot.query.filter_by(poll_id=poll_id, voided=False).count(),
        film_count=len(films),
    )


@app.route("/poll/<int:poll_id>/vote", methods=["POST"])
def vote(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    code = normalize_code(request.form.get("code"))
    if not poll.is_open:
        bc = find_code(poll, code)
        if not in_grace(poll, code_use(poll_id, bc) if bc else None):
            flash("Voting closed before this ballot was sent.", "error")
            return redirect(url_for("ballot", poll_id=poll_id))

    back = redirect(url_for("ballot", poll_id=poll_id, code=code or None))

    try:
        raw = json.loads(request.form.get("ranking", "[]"))
    except (ValueError, TypeError):
        raw = None
    ranking = validate_ranking(raw, {f.id for f in Film.query.filter_by(poll_id=poll_id)}, poll.top_n)
    if ranking is None:
        flash(f"That ballot wasn't valid. Pick between 1 and {poll.top_n} different films.", "error")
        return back

    if not pin_ok(poll):
        flash("Enter the room PIN shown on the screen first.", "error")
        return back
    if not scan_ok(poll):
        flash("Scan the QR code on the screen at the front first.", "error")
        return back

    device = device_id()
    if poll.require_code:
        if find_code(poll, code) is None and code_guessing_blocked():
            flash(too_many_wrong(), "error")
            return redirect(url_for("ballot", poll_id=poll_id))
        # Claim the code and store the ballot in one transaction: the UPDATE
        # only succeeds for an unused code, so two submits can't both win.
        now = datetime.utcnow()
        bc = find_code(poll, code)
        claimed = 0
        if bc is not None:
            code_use(poll_id, bc, create=True)
            claimed = (CodeUse.query
                       .filter(CodeUse.code_id == bc.id, CodeUse.poll_id == poll_id,
                               CodeUse.used_at.is_(None))
                       .update({"used_at": now}, synchronize_session=False))
        if claimed != 1:
            db.session.rollback()
            if receipt_for(poll_id, code):          # double tap: the first submit counted
                return redirect(url_for("thank_you", poll_id=poll_id))
            if bc is not None and Ballot.query.filter_by(
                    poll_id=poll_id, code_id=bc.id, device_id=device).first():
                # Two submits from this phone raced on flaky WiFi; the other one counted.
                return redirect(url_for("thank_you", poll_id=poll_id))
            if bc is None:
                note_wrong_code(poll_id)            # only made-up codes count as guessing
            flash("That code isn't valid or has already been used in this poll.", "error")
            return redirect(url_for("ballot", poll_id=poll_id))
        # One phone may vote for several people (each with their own code),
        # so every coded ballot gets its own token.
        token = str(uuid.uuid4())
        db.session.add(Ballot(poll_id=poll_id, voter_token=token, device_id=device,
                              ranking=json.dumps(ranking), code_id=bc.id))
    else:
        nonce = scan_nonce(poll) if poll.require_scan else None
        if nonce and Ballot.query.filter_by(poll_id=poll_id, scan_nonce=nonce).first():
            flash("This scan already sent a ballot. Each scan of the screen counts once.", "error")
            return redirect(url_for("ballot", poll_id=poll_id))
        token = voter_cookie(poll_id) or str(uuid.uuid4())
        db.session.add(Ballot(poll_id=poll_id, voter_token=token, device_id=device,
                              ranking=json.dumps(ranking), scan_nonce=nonce))

    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        flash("A ballot has already been submitted from this browser.", "error")
        return redirect(url_for("ballot", poll_id=poll_id))

    labels = film_labels(poll_films(poll_id))
    remember_receipt(poll_id, code if poll.require_code else "", [labels[f] for f in ranking])
    resp = make_response(redirect(url_for("thank_you", poll_id=poll_id)))
    resp.set_cookie(cookie_name(poll_id), token, max_age=COOKIE_MAX_AGE,
                    httponly=True, samesite="Lax", secure=COOKIE_SECURE)
    resp.set_cookie("rcv_device", device, max_age=COOKIE_MAX_AGE,
                    httponly=True, samesite="Lax", secure=COOKIE_SECURE)
    return resp


@app.route("/poll/<int:poll_id>/thanks")
def thank_you(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    return render_template("thank_you.html", poll=poll, receipt=receipt_for(poll_id))


# ── Admin auth ────────────────────────────────────────────────────────────────

def admin_required(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        if not session.get("admin_logged_in"):
            return redirect(url_for("admin_login"))
        return f(*args, **kwargs)
    return decorated


ADMIN_DEVICE_COOKIE  = "rcv_admin_device"
ADMIN_DEVICE_MAX_AGE = 365 * 24 * 3600


def _admin_device_signer():
    return URLSafeTimedSerializer(app.secret_key, salt="admin-device")


def trusted_admin_device():
    tok = request.cookies.get(ADMIN_DEVICE_COOKIE, "")
    if not tok:
        return False
    try:
        return _admin_device_signer().loads(tok, max_age=ADMIN_DEVICE_MAX_AGE) == "admin"
    except BadSignature:
        return False


@app.route("/admin/login", methods=["GET", "POST"])
def admin_login():
    if request.method == "POST":
        ip, sk = client_ip(), session_key()
        # A laptop that logged in before is never locked out, so a student
        # flooding wrong passwords from the same WiFi can't stop the organizer.
        if not trusted_admin_device() and (login_fail_session.blocked(sk) or login_fail_ip.blocked(ip)):
            flash("Too many wrong passwords on this network. Wait 10 minutes, or log in from a "
                  "laptop that has logged in to admin before.", "error")
            return render_template("admin_login.html"), 429
        if ADMIN_PASSWORD and hmac.compare_digest(
                request.form.get("password", "").encode(), ADMIN_PASSWORD.encode()):
            session.clear()
            session.permanent = True      # stays logged in when the laptop lid closes
            session["admin_logged_in"] = True
            resp = make_response(redirect(url_for("admin_home")))
            resp.set_cookie(ADMIN_DEVICE_COOKIE, _admin_device_signer().dumps("admin"),
                            max_age=ADMIN_DEVICE_MAX_AGE, httponly=True, samesite="Lax",
                            secure=COOKIE_SECURE)
            return resp
        login_fail_session.hit(sk)
        login_fail_ip.hit(ip)
        flash("Incorrect password.", "error")
    return render_template("admin_login.html")


@app.route("/admin/logout", methods=["POST"])
def admin_logout():
    session.clear()
    return redirect(url_for("admin_login"))


# ── Admin: poll list ──────────────────────────────────────────────────────────

@app.route("/admin")
@admin_required
def admin_home():
    polls = Poll.query.order_by(Poll.created_at.desc()).all()
    for p in polls:
        p.ballot_count = Ballot.query.filter_by(poll_id=p.id, voided=False).count()
        p.film_count   = Film.query.filter_by(poll_id=p.id).count()
    return render_template("admin_home.html", polls=polls,
                           books=CodeBook.query.order_by(CodeBook.created_at.desc()).all())


def _read_top_n(default=5):
    try:
        return min(20, max(1, int(request.form.get("top_n", default))))
    except (ValueError, TypeError):
        return default


@app.route("/admin/polls/create", methods=["POST"])
@admin_required
def admin_create_poll():
    name = request.form.get("name", "").strip()
    desc = request.form.get("description", "").strip()
    if not name:
        flash("Poll name is required.", "error")
        return redirect(url_for("admin_home"))
    poll = Poll(name=name, description=desc, top_n=_read_top_n(),
                require_code=request.form.get("require_code") == "1",
                require_pin=request.form.get("room") == "pin" or request.form.get("require_pin") == "1",
                require_scan=request.form.get("room") == "scan",
                shuffle=request.form.get("shuffle") == "1")
    if poll.require_code:
        choice = request.form.get("book", "new")
        book = db.session.get(CodeBook, int(choice)) if choice.isdigit() else None
        if book is None:
            book = CodeBook(name=f"{name} codes")
            db.session.add(book)
        poll.book = book
    db.session.add(poll)
    db.session.commit()
    flash(f'Poll "{name}" created.', "success")
    return redirect(url_for("admin_poll", poll_id=poll.id))


@app.route("/admin/polls/<int:poll_id>/delete", methods=["POST"])
@admin_required
def admin_delete_poll(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    name = poll.name
    Ballot.query.filter_by(poll_id=poll_id).delete()
    CodeUse.query.filter_by(poll_id=poll_id).delete()
    db.session.delete(poll)
    db.session.commit()
    flash(f'Poll "{name}" deleted.', "success")
    return redirect(url_for("admin_home"))


# ── Admin: poll detail ────────────────────────────────────────────────────────

def ballots_per_minute(ballots):
    buckets = defaultdict(int)
    for b in ballots:
        buckets[local_time(b.submitted_at).replace(second=0, microsecond=0)] += 1
    rows = sorted(buckets.items())
    peak = max((n for _, n in rows), default=0)
    return [{"minute": m, "count": n, "pct": round(n / peak * 100) if peak else 0} for m, n in rows], peak


@app.route("/admin/polls/<int:poll_id>")
@admin_required
def admin_poll(poll_id):
    poll    = Poll.query.get_or_404(poll_id)
    films   = enrich_films(poll_films(poll_id))
    labels  = film_labels(films)
    ballots = Ballot.query.filter_by(poll_id=poll_id).order_by(Ballot.submitted_at.desc(), Ballot.id.desc()).all()
    counted = sum(1 for b in ballots if not b.voided)

    # Number phones in order of first ballot, so "phone 7" reads naturally.
    phone_no, per_phone = {}, defaultdict(int)
    for b in sorted(ballots, key=lambda b: (b.submitted_at, b.id)):
        if b.device_id:
            phone_no.setdefault(b.device_id, len(phone_no) + 1)
            per_phone[b.device_id] += 1
    ballot_rows = [{
        "id": b.id, "at": local_time(b.submitted_at), "voided": b.voided,
        "code": b.code.code if b.code else None,
        "phone": phone_no.get(b.device_id), "phone_count": per_phone.get(b.device_id, 0),
        "picks": [labels.get(fid, "(removed film)") for fid in json.loads(b.ranking)],
    } for b in ballots]
    shared_phones = sum(1 for n in per_phone.values() if n > 1)
    codeless = sum(1 for b in ballots if not b.voided and b.code_id is None)
    # Open + scan: ballots per QR code shown on the screen (and per door code).
    per_qr = defaultdict(int)
    for b in ballots:
        if b.scan_nonce and not b.voided:
            per_qr[b.scan_nonce.split(".", 1)[0]] += 1
    qr_groups = sorted(({"via": k, "count": n} for k, n in per_qr.items()), key=lambda g: -g["count"])
    timeline, peak = ballots_per_minute(ballots)

    stats = book_stats(poll)
    ever_opened = poll.is_open or poll.closed_at is not None or len(ballots) > 0

    placements, rounds, winner = [], None, None
    if not poll.is_open and counted > 0:
        placements, rounds, winner = compute_results(poll, films)
    tie_places = [p["place"] for p in placements if any(r["note"] for r in p["rounds"])]
    grace_left = 0
    if not poll.is_open and poll.closed_at and poll.require_code:
        grace_left = max(0, int(GRACE_SECONDS - (datetime.utcnow() - poll.closed_at).total_seconds()))

    return render_template(
        "admin_poll.html",
        poll=poll, films=films,
        ballot_count=counted, voided_count=len(ballots) - counted,
        ballot_rows=ballot_rows, timeline=timeline, peak=peak,
        code_total=stats["total"], code_used=stats["used"], on_ballot=stats["on_ballot"],
        books=CodeBook.query.order_by(CodeBook.created_at.desc()).all(),
        import_sources=import_sources(poll),
        ever_opened=ever_opened, grace=GRACE_SECONDS, grace_left=grace_left,
        tie_places=tie_places, shared_phones=shared_phones, codeless=codeless,
        wrong_codes=wrong_codes_seen.get(poll_id, 0),
        printed=stats["printed"], unprinted=stats["unprinted"],
        public_url_warning=public_url_warning(), door_code=door_code_live(poll) if poll.require_scan and poll.is_open else "",
        door_left=int((poll.door_expires - datetime.utcnow()).total_seconds()) if door_code_live(poll) else 0,
        qr_groups=qr_groups,
        rounds=rounds, winner=winner, placements=placements,
    )


@app.route("/admin/polls/<int:poll_id>/open", methods=["POST"])
@admin_required
def admin_open_poll(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    if Film.query.filter_by(poll_id=poll_id).count() == 0:
        flash("Add at least one film before opening the poll.", "error")
        return redirect(url_for("admin_poll", poll_id=poll_id))
    stats = book_stats(poll)
    if poll.require_code and stats["total"] <= stats["used"]:
        flash("This poll needs ballot codes. Pick a code book with unused codes before opening.", "error")
        return redirect(url_for("admin_poll", poll_id=poll_id))
    if poll.require_pin:
        poll.room_pin = new_pin()
    poll.room_key = secrets.token_hex(8)      # every phone scans again after a reopen
    poll.is_open = True
    poll.results_visible = False
    poll.closed_at = None
    db.session.commit()
    flash("Poll is now open.", "success")
    return redirect(url_for("admin_poll", poll_id=poll_id))


@app.route("/admin/polls/<int:poll_id>/close", methods=["POST"])
@admin_required
def admin_close_poll(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    poll.is_open = False
    poll.closed_at = datetime.utcnow()
    db.session.commit()
    flash(f"Poll closed. Students already on the ballot have {GRACE_SECONDS} seconds to send it. "
          "Check the ballot list before revealing results.", "success")
    return redirect(url_for("admin_poll", poll_id=poll_id))


@app.route("/admin/polls/<int:poll_id>/results/toggle", methods=["POST"])
@admin_required
def admin_toggle_results(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    if poll.is_open:
        flash("Close the poll before revealing results.", "error")
        return redirect(url_for("admin_poll", poll_id=poll_id))
    if not poll.results_visible and still_counting(poll):
        flash(f"Late ballots can still arrive for {still_counting(poll)} more seconds. Reveal after that.", "error")
        return redirect(url_for("admin_poll", poll_id=poll_id))
    poll.results_visible = not poll.results_visible
    db.session.commit()
    status = "visible" if poll.results_visible else "hidden"
    flash(f"Results are now {status}. Public URL: /poll/{poll_id}/results", "success")
    return redirect(url_for("admin_poll", poll_id=poll_id))


@app.route("/admin/polls/<int:poll_id>/export/winners")
@admin_required
def admin_export_winners(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    if poll.is_open:
        flash("Close the poll before exporting winners.", "error")
        return redirect(url_for("admin_poll", poll_id=poll_id))
    if still_counting(poll):
        flash(f"Late ballots can still arrive for {still_counting(poll)} more seconds. Export after that.", "error")
        return redirect(url_for("admin_poll", poll_id=poll_id))

    films = poll_films(poll_id)
    by_id = {f.id: f for f in films}
    placements, _, _ = compute_results(poll, films)

    out    = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(["title", "student", "genre", "class", "professor", "semester", "place"])
    for p in placements:
        f = by_id[p["film_id"]]
        writer.writerow([f.title, f.student, f.genre, f.class_num, f.professor, f.semester, p["place"]])

    safe_name = "".join(c if c.isalnum() or c in "-_ " else "" for c in poll.name)
    safe_name = safe_name.strip().replace(" ", "-").lower() or "poll"
    resp = make_response(out.getvalue())
    resp.headers["Content-Type"]        = "text/csv"
    resp.headers["Content-Disposition"] = f"attachment; filename={safe_name}-winners.csv"
    return resp


@app.route("/admin/polls/<int:poll_id>/rename", methods=["POST"])
@admin_required
def admin_rename_poll(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    name = request.form.get("name", "").strip()
    desc = request.form.get("description", "").strip()
    if not name:
        flash("Name is required.", "error")
        return redirect(url_for("admin_poll", poll_id=poll_id))
    top_n = _read_top_n(poll.top_n)
    if poll.is_open and top_n != poll.top_n:
        flash("Close the poll before changing how many picks voters make.", "error")
        return redirect(url_for("admin_poll", poll_id=poll_id))
    poll.name, poll.description, poll.top_n = name, desc, top_n
    db.session.commit()
    flash("Poll updated.", "success")
    return redirect(url_for("admin_poll", poll_id=poll_id))


# ── Admin: ballot codes ───────────────────────────────────────────────────────

@app.route("/admin/polls/<int:poll_id>/codes/require", methods=["POST"])
@admin_required
def admin_toggle_require_code(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    stop = refuse_while_open(poll, "changing the ballot-code setting")
    if stop:
        return stop
    mode = request.form.get("mode")
    poll.require_code = (mode == "codes") if mode in ("open", "codes") else not poll.require_code
    if poll.require_code and poll.book is None:
        poll.book = CodeBook(name=f"{poll.name} codes")
    db.session.commit()
    flash("Guarded voting: each voter needs a printed ballot code." if poll.require_code
          else "Open voting: anyone with the link or the QR on the screen can vote, once per browser. "
               "A private window counts as a new browser.", "success")
    return redirect(url_for("admin_poll", poll_id=poll_id))


@app.route("/admin/polls/<int:poll_id>/shuffle", methods=["POST"])
@admin_required
def admin_toggle_shuffle(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    stop = refuse_while_open(poll, "changing the film order setting")
    if stop:
        return stop
    poll.shuffle = not poll.shuffle
    db.session.commit()
    flash("Films now appear in a random order on each ballot." if poll.shuffle
          else "Films now appear in upload order on every ballot.", "success")
    return redirect(url_for("admin_poll", poll_id=poll_id))


@app.route("/admin/polls/<int:poll_id>/book", methods=["POST"])
@admin_required
def admin_set_book(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    stop = refuse_while_open(poll, "changing the code book")
    if stop:
        return stop
    choice = request.form.get("book", "")
    if choice == "new":
        poll.book = CodeBook(name=request.form.get("name", "").strip() or f"{poll.name} codes")
    else:
        book = db.session.get(CodeBook, int(choice)) if choice.isdigit() else None
        if book is None:
            abort(404)
        poll.book = book
    db.session.commit()
    flash(f'This poll now uses the code book "{poll.book.name}".', "success")
    return redirect(url_for("admin_poll", poll_id=poll_id) + "#codes")


@app.route("/admin/polls/<int:poll_id>/room", methods=["POST"])
@admin_required
def admin_room_check(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    stop = refuse_while_open(poll, "changing the room check")
    if stop:
        return stop
    mode = request.form.get("mode")
    if mode not in ("none", "pin", "scan"):
        return redirect(url_for("admin_poll", poll_id=poll_id))
    poll.require_pin, poll.require_scan = mode == "pin", mode == "scan"
    db.session.commit()
    flash({"none": "Room check off. Anyone with the link can vote.",
           "pin": "Room PIN on. A new PIN is made each time you open the poll; it shows on the voting screen.",
           "scan": "Scan the screen on. Students must scan the changing QR on the voting screen to vote."}[mode],
          "success")
    return redirect(url_for("admin_poll", poll_id=poll_id) + "#pin")


@app.route("/admin/polls/<int:poll_id>/pin", methods=["POST"])
@admin_required
def admin_toggle_pin(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    stop = refuse_while_open(poll, "turning the room PIN on or off")
    if stop:
        return stop
    poll.require_pin = not poll.require_pin
    db.session.commit()
    flash("Room PIN on. A new PIN is made each time you open the poll; it shows on the voting screen."
          if poll.require_pin else "Room PIN off.", "success")
    return redirect(url_for("admin_poll", poll_id=poll_id))


@app.route("/admin/polls/<int:poll_id>/door/new", methods=["POST"])
@admin_required
def admin_new_door_code(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    if not (poll.is_open and poll.require_scan):
        flash("Door codes are for an open poll that uses Scan the screen.", "error")
        return redirect(url_for("admin_poll", poll_id=poll_id))
    poll.door_code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))
    poll.door_expires = datetime.utcnow() + timedelta(seconds=DOOR_SECONDS)
    db.session.commit()
    return redirect(url_for("admin_poll", poll_id=poll_id) + "#pin")


@app.route("/admin/polls/<int:poll_id>/screen/new", methods=["POST"])
@admin_required
def admin_new_screen_link(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    poll.screen_key = secrets.token_hex(8)
    db.session.commit()
    flash("New screen link made. The old one stops working: open the voting screen again.", "success")
    return redirect(url_for("admin_poll", poll_id=poll_id))


@app.route("/admin/polls/<int:poll_id>/lockouts/clear", methods=["POST"])
@admin_required
def admin_clear_lockouts(poll_id):
    for lim in (bad_code_session, bad_code_ip, login_fail_session, login_fail_ip):
        lim.hits.clear()
    wrong_codes_seen.pop(poll_id, None)
    flash("Lockouts cleared. Every phone can try codes and PINs again.", "success")
    return redirect(url_for("admin_poll", poll_id=poll_id))


@app.route("/admin/polls/<int:poll_id>/pin/new", methods=["POST"])
@admin_required
def admin_new_pin(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    poll.room_pin = new_pin()
    db.session.commit()
    flash("New room PIN made. Students who already entered the old one must enter the new one.", "success")
    return redirect(url_for("admin_poll", poll_id=poll_id))


@app.route("/admin/polls/<int:poll_id>/pin/show")
@admin_required
def admin_show_pin(poll_id):
    return redirect(url_for("admin_show_screen", poll_id=poll_id))


SCREEN_MAX_AGE = 12 * 3600


def _screen_signer():
    return URLSafeTimedSerializer(app.secret_key, salt="voting-screen")


@app.route("/admin/polls/<int:poll_id>/show")
@admin_required
def admin_show_screen(poll_id):
    """Hands the projector its own signed link, so the screen keeps working if the
    admin logs out or the admin session ends mid-vote."""
    poll = Poll.query.get_or_404(poll_id)
    if not poll.screen_key:
        poll.screen_key = secrets.token_hex(8)
        db.session.commit()
    return redirect(url_for("voting_screen", token=_screen_signer().dumps([poll_id, poll.screen_key])))


@app.route("/screen/<token>")
def voting_screen(token):
    """Full-screen page for the projector: the poll's QR, its short link and the room PIN."""
    expired = (render_template("error.html", title="This screen link has expired",
                               message="Open the voting screen again from the poll's admin page."), 404)
    try:
        poll_id, key = _screen_signer().loads(token, max_age=SCREEN_MAX_AGE)
    except (BadSignature, ValueError, TypeError):
        return expired
    poll = Poll.query.get_or_404(poll_id)
    if not poll.screen_key or not hmac.compare_digest(str(key), poll.screen_key):
        return expired
    base = public_base()
    scan = poll.require_scan and poll.is_open and poll.room_key
    return render_template("pin_show.html", poll=poll,
                           poll_url=f"{base}/in/{poll.id}/{scan_token(poll)}" if scan else f"{base}/poll/{poll.id}",
                           scan_step=SCAN_STEP,
                           short_url=f"{base.split('://', 1)[-1]}/poll/{poll.id}",
                           url_warning=public_url_warning())


# ── Admin: code books ─────────────────────────────────────────────────────────

@app.route("/admin/books")
@admin_required
def admin_books():
    books = CodeBook.query.order_by(CodeBook.created_at.desc()).all()
    for b in books:
        b.code_count = BallotCode.query.filter_by(book_id=b.id).count()
        b.printed = BallotCode.query.filter(BallotCode.book_id == b.id, BallotCode.printed_at.isnot(None)).count()
    return render_template("admin_books.html", books=books)


@app.route("/admin/books/create", methods=["POST"])
@admin_required
def admin_create_book():
    name = request.form.get("name", "").strip()
    if not name:
        flash("Give the code book a name, e.g. \"Fall 2026 Showcase audience\".", "error")
        return redirect(url_for("admin_books"))
    book = CodeBook(name=name)
    db.session.add(book)
    db.session.flush()
    count = _read_count()
    if count:
        new_codes(book.id, count)
    db.session.commit()
    flash(f'Code book "{name}" created{f" with {count} codes" if count else ""}.', "success")
    return redirect(url_for("admin_book", book_id=book.id))


@app.route("/admin/books/<int:book_id>")
@admin_required
def admin_book(book_id):
    book = CodeBook.query.get_or_404(book_id)
    q = BallotCode.query.filter_by(book_id=book_id)
    polls = Poll.query.filter_by(book_id=book_id).order_by(Poll.created_at).all()
    for p in polls:
        p.used = CodeUse.query.filter(CodeUse.poll_id == p.id, CodeUse.used_at.isnot(None)).count()
    return render_template("admin_book.html", book=book, polls=polls,
                           total=q.count(), printed=q.filter(BallotCode.printed_at.isnot(None)).count(),
                           unprinted=q.filter(BallotCode.printed_at.is_(None)).count(),
                           public_url_warning=public_url_warning())


@app.route("/admin/books/<int:book_id>/rename", methods=["POST"])
@admin_required
def admin_rename_book(book_id):
    book = CodeBook.query.get_or_404(book_id)
    name = request.form.get("name", "").strip()
    if name:
        book.name = name
        db.session.commit()
        flash("Code book renamed.", "success")
    return redirect(url_for("admin_book", book_id=book_id))


def _read_count():
    try:
        count = int(request.form.get("count", 0) or 0)
    except (ValueError, TypeError):
        count = -1
    if not 0 <= count <= MAX_CODES_PER_BATCH:
        flash(f"Generate between 1 and {MAX_CODES_PER_BATCH} codes at a time.", "error")
        return 0
    return count


@app.route("/admin/books/<int:book_id>/generate", methods=["POST"])
@admin_required
def admin_generate_codes(book_id):
    CodeBook.query.get_or_404(book_id)
    count = _read_count()
    if count:
        new_codes(book_id, count)
        db.session.commit()
        flash(f"{count} ballot codes created. Print the new slips and hand one to each person.", "success")
    back = request.form.get("back") or url_for("admin_book", book_id=book_id)
    return redirect(back if back.startswith("/admin/") else url_for("admin_book", book_id=book_id))


@app.route("/admin/books/<int:book_id>/print")
@admin_required
def admin_print_codes(book_id):
    book = CodeBook.query.get_or_404(book_id)
    reprint = request.args.get("all") == "1"
    q = BallotCode.query.filter_by(book_id=book_id)
    if not reprint:
        q = q.filter(BallotCode.printed_at.is_(None))
    codes = q.order_by(BallotCode.id).all()
    now = datetime.utcnow()
    for c in codes:
        c.printed_at = c.printed_at or now
    db.session.commit()
    base = public_base()
    return render_template("codes_print.html", book=book, codes=codes, reprint=reprint,
                           slip_url=f"{base}/v",
                           short_url=f"{base.split('://', 1)[-1]}/v",
                           public_url_warning=public_url_warning())


@app.route("/admin/books/<int:book_id>/unused/delete", methods=["POST"])
@admin_required
def admin_delete_unused_codes(book_id):
    CodeBook.query.get_or_404(book_id)
    used_ids = {c for (c,) in db.session.query(CodeUse.code_id).filter(CodeUse.used_at.isnot(None))} | \
               {c for (c,) in db.session.query(Ballot.code_id).filter(Ballot.code_id.isnot(None))}
    victims = [c for c in BallotCode.query.filter_by(book_id=book_id) if c.id not in used_ids]
    for c in victims:
        CodeUse.query.filter_by(code_id=c.id).delete()
        db.session.delete(c)
    db.session.commit()
    flash(f"{len(victims)} never-used code(s) deleted. Those slips no longer work.", "success")
    return redirect(url_for("admin_book", book_id=book_id))


# ── Admin: import winners ─────────────────────────────────────────────────────

def import_sources(poll):
    """Closed polls with counted ballots that winners can be imported from."""
    out = []
    for p in Poll.query.filter(Poll.id != poll.id, Poll.is_open.is_(False)).order_by(Poll.created_at).all():
        n = Ballot.query.filter_by(poll_id=p.id, voided=False).count()
        if n:
            out.append({"id": p.id, "name": p.name, "ballots": n, "counting": still_counting(p)})
    return out


@app.route("/admin/polls/<int:poll_id>/import", methods=["POST"])
@admin_required
def admin_import_winners(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    stop = refuse_while_open(poll, "importing films")
    if stop:
        return stop
    try:
        top = min(5, max(1, int(request.form.get("top", 3))))
    except (ValueError, TypeError):
        top = 3
    source_ids = [int(x) for x in request.form.getlist("source") if x.isdigit()]
    if not source_ids:
        flash("Tick at least one poll to import winners from.", "error")
        return redirect(url_for("admin_poll", poll_id=poll_id) + "#import")

    max_order = db.session.query(db.func.max(Film.sort_order)).filter_by(poll_id=poll_id).scalar() or 0
    here = Film.query.filter_by(poll_id=poll_id).all()
    by_source = {(f.source_poll_id, f.source_film_id): f for f in here if f.source_poll_id}
    old_text = {f.source for f in here if f.source and not f.source_poll_id}   # imported before ids were kept
    added, updated, kept, ties, refused, dropped, short = 0, 0, 0, [], [], [], []
    for sid in source_ids:
        src = db.session.get(Poll, sid)
        if src is None or src.id == poll.id:
            continue
        if src.is_open or still_counting(src):
            refused.append(src.name)
            continue
        films = poll_films(src.id)
        by_id = {f.id: f for f in films}
        placements, _, _ = compute_results(src, films)
        if len(placements) < top:
            short.append(f"{src.name} has only {len(placements)} placed")
        winners = set()
        for p in placements[:top]:
            f = by_id[p["film_id"]]
            winners.add(f.id)
            source = f"{ordinal(p['place'])} place, {src.name}"
            if any(r["note"] for r in p["rounds"]):
                ties.append(f"{ordinal(p['place'])} in {src.name}")
            mine = by_source.get((src.id, f.id))
            if mine:
                if mine.source != source:
                    mine.source = source
                    updated += 1
                else:
                    kept += 1
                continue
            if source in old_text:
                kept += 1
                continue
            max_order += 1
            film = Film(poll_id=poll_id, title=f.title, student=f.student, genre=f.genre,
                        semester=f.semester, class_num=f.class_num, professor=f.professor,
                        sort_order=max_order, source=source, source_poll_id=src.id, source_film_id=f.id)
            db.session.add(film)
            by_source[(src.id, f.id)] = film
            added += 1
        dropped += [f.title for (spid, sfid), f in by_source.items()
                    if spid == src.id and sfid not in winners and f.id]
    db.session.commit()
    msg = f"{added} film(s) imported."
    if updated:
        msg += f" {updated} place(s) updated."
    if kept:
        msg += f" {kept} already here."
    if short:
        msg += f" {'; '.join(short)}."
    if dropped:
        msg += f" No longer in the top {top}, remove if you want: {', '.join(dropped)}."
    if refused:
        msg += f" Not imported, still open or counting: {', '.join(refused)}."
    if ties:
        msg += f" Decided by a tie-break: {', '.join(ties)}. Check those results before the showcase."
    flash(msg, "error" if ties or refused or dropped else "success")
    return redirect(url_for("admin_poll", poll_id=poll_id))


def ordinal(n):
    return f"{n}{'th' if 10 <= n % 100 <= 20 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"


def public_base():
    return (os.environ.get("PUBLIC_URL") or request.host_url).rstrip("/")


def public_url_warning():
    """Slips printed from a LAN-IP or localhost address won't open on students' phones."""
    if os.environ.get("PUBLIC_URL"):
        return None
    host = request.host.split(":")[0]
    if host in ("localhost", "127.0.0.1", "0.0.0.0") or re.fullmatch(r"[\d.]+", host):
        return (f"You opened admin at {request.host}, so slips and the voting-screen QR would point there and may not open on "
                "students' phones. Set PUBLIC_URL (for example https://vote.example.edu) or open admin "
                "at the public address before printing.")
    return None


# ── Admin: ballots ────────────────────────────────────────────────────────────

@app.route("/admin/polls/<int:poll_id>/ballots/<int:ballot_id>/void", methods=["POST"])
@admin_required
def admin_void_ballot(poll_id, ballot_id):
    b = Ballot.query.filter_by(id=ballot_id, poll_id=poll_id).first_or_404()
    b.voided    = not b.voided
    b.voided_at = datetime.utcnow() if b.voided else None
    db.session.commit()
    flash(f"Ballot #{b.id} {'voided. It no longer counts' if b.voided else 'restored. It counts again'}.", "success")
    return redirect(url_for("admin_poll", poll_id=poll_id) + "#ballots")


@app.route("/admin/polls/<int:poll_id>/ballots/void-bulk", methods=["POST"])
@admin_required
def admin_void_bulk(poll_id):
    """Undo a burst in one click: every ballot in one minute, or every ballot without a code."""
    Poll.query.get_or_404(poll_id)
    live = Ballot.query.filter_by(poll_id=poll_id, voided=False).all()
    minute = request.form.get("minute", "")
    via = request.form.get("via", "")
    if request.form.get("nocode") == "1":
        hit, what = [b for b in live if b.code_id is None], "without a code"
    elif via:
        hit = [b for b in live if b.scan_nonce and b.scan_nonce.split(".", 1)[0] == via]
        what = "from door codes" if via == "door" else "from that one QR code"
    elif minute:
        hit = [b for b in live if local_time(b.submitted_at).strftime("%Y-%m-%dT%H:%M") == minute]
        what = f"sent at {minute[-5:]}"
    else:
        hit, what = [], ""
    now = datetime.utcnow()
    for b in hit:
        b.voided, b.voided_at = True, now
    db.session.commit()
    flash(f"{len(hit)} ballot(s) {what} voided. Each can be restored from the list.", "success")
    return redirect(url_for("admin_poll", poll_id=poll_id) + "#ballots")


@app.route("/admin/polls/<int:poll_id>/ballots/export")
@admin_required
def admin_export_ballots(poll_id):
    Poll.query.get_or_404(poll_id)
    labels = film_labels(poll_films(poll_id))
    out    = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(["ballot", "submitted_utc", "code", "device", "counted", "picks"])
    for b in Ballot.query.filter_by(poll_id=poll_id).order_by(Ballot.submitted_at).all():
        writer.writerow([b.id, b.submitted_at.isoformat(timespec="seconds"),
                         b.code.code if b.code else "", (b.device_id or "")[:8], "no" if b.voided else "yes",
                         " > ".join(labels.get(f, "(removed film)") for f in json.loads(b.ranking))])
    resp = make_response(out.getvalue())
    resp.headers["Content-Type"]        = "text/csv"
    resp.headers["Content-Disposition"] = f"attachment; filename=poll-{poll_id}-ballots.csv"
    return resp


# ── Admin: films ──────────────────────────────────────────────────────────────

@app.route("/admin/polls/<int:poll_id>/films/add", methods=["POST"])
@admin_required
def admin_add_film(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    stop = refuse_while_open(poll, "adding films")
    if stop:
        return stop
    title     = request.form.get("title",     "").strip()
    student   = request.form.get("student",   "").strip()
    genre     = request.form.get("genre",     "").strip()
    semester  = request.form.get("semester",  "").strip()
    class_num = request.form.get("class_num", "").strip()
    professor = request.form.get("professor", "").strip()
    if not title:
        flash("Film title is required.", "error")
        return redirect(url_for("admin_poll", poll_id=poll_id))
    max_order = db.session.query(db.func.max(Film.sort_order)).filter_by(poll_id=poll_id).scalar() or 0
    db.session.add(Film(
        poll_id=poll_id, title=title, student=student, genre=genre,
        semester=semester, class_num=class_num, professor=professor,
        sort_order=max_order + 1,
    ))
    db.session.commit()
    flash(f'"{title}" added.', "success")
    return redirect(url_for("admin_poll", poll_id=poll_id))


@app.route("/admin/polls/<int:poll_id>/films/<int:film_id>/delete", methods=["POST"])
@admin_required
def admin_delete_film(poll_id, film_id):
    poll = Poll.query.get_or_404(poll_id)
    stop = refuse_while_open(poll, "removing films")
    if stop:
        return stop
    film = Film.query.filter_by(id=film_id, poll_id=poll_id).first_or_404()
    db.session.delete(film)
    db.session.commit()
    flash(f'"{film.title}" removed.', "success")
    return redirect(url_for("admin_poll", poll_id=poll_id))


@app.route("/admin/polls/<int:poll_id>/films/upload", methods=["POST"])
@admin_required
def admin_upload_csv(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    stop = refuse_while_open(poll, "importing films")
    if stop:
        return stop
    f = request.files.get("csv_file")
    if not f or not f.filename.lower().endswith(".csv"):
        flash("Please upload a .csv file.", "error")
        return redirect(url_for("admin_poll", poll_id=poll_id))

    try:
        stream = io.StringIO(f.stream.read().decode("utf-8-sig"))
    except UnicodeDecodeError:
        flash("That file isn't UTF-8 text. Export it from your spreadsheet as 'CSV UTF-8'.", "error")
        return redirect(url_for("admin_poll", poll_id=poll_id))
    reader  = csv.DictReader(stream)
    headers = {c.strip().lower() for c in (reader.fieldnames or [])}

    if "title" not in headers:
        flash("CSV must include a 'title' column.", "error")
        return redirect(url_for("admin_poll", poll_id=poll_id))

    added, skipped = 0, 0
    max_order = db.session.query(db.func.max(Film.sort_order)).filter_by(poll_id=poll_id).scalar() or 0
    next_order = max_order + 1

    for row in reader:
        row   = {(k or "").strip().lower(): (v or "").strip() for k, v in row.items() if isinstance(v, str) or v is None}
        title = row.get("title", "")
        if not title:
            skipped += 1
            continue
        db.session.add(Film(
            poll_id    = poll_id,
            title      = title[:200],
            student    = row.get("student",   "")[:200],
            genre      = row.get("genre",     "")[:100],
            semester   = row.get("semester",  "")[:50],
            class_num  = row.get("class",     "")[:50],
            professor  = row.get("professor", "")[:100],
            sort_order = next_order,
        ))
        next_order += 1
        added += 1

    db.session.commit()
    flash(f"{added} film(s) imported, {skipped} row(s) skipped.", "success")
    return redirect(url_for("admin_poll", poll_id=poll_id))


@app.route("/admin/films/template")
@admin_required
def admin_csv_template():
    out    = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(["title", "student", "genre", "class", "professor", "semester"])
    writer.writerow(["My Short Film",      "Jane Smith",   "Drama, Thriller",    "Cinema 033", "Prof. Garcia",  "Fall 2025"])
    writer.writerow(["Another Story",      "Alex Johnson", "Documentary",        "Cinema 002", "Prof. Kim",     "Fall 2025"])
    writer.writerow(["The Final Frame",    "Sam Lee",      "Horror, Sci-Fi",     "Cinema 012", "Prof. Patel",   "Spring 2026"])
    writer.writerow(["Festival Entry One", "Casey Brown",  "Comedy",             "Cinema 010", "Prof. Nguyen",  "Spring 2024"])
    resp = make_response(out.getvalue())
    resp.headers["Content-Type"]        = "text/csv"
    resp.headers["Content-Disposition"] = "attachment; filename=films_template.csv"
    return resp


@app.route("/admin/polls/<int:poll_id>/ballots/clear", methods=["POST"])
@admin_required
def admin_clear_ballots(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    stop = refuse_while_open(poll, "clearing ballots")
    if stop:
        return stop
    n = Ballot.query.filter(Ballot.poll_id == poll_id, Ballot.code_id.isnot(None)).count()
    Ballot.query.filter_by(poll_id=poll_id).delete()
    CodeUse.query.filter_by(poll_id=poll_id).delete()
    db.session.commit()
    flash(f"All ballots cleared. {n} slip(s) can vote in this poll again.", "success")
    return redirect(url_for("admin_poll", poll_id=poll_id))


@app.route("/admin/polls/<int:poll_id>/films/clear", methods=["POST"])
@admin_required
def admin_clear_films(poll_id):
    poll = Poll.query.get_or_404(poll_id)
    stop = refuse_while_open(poll, "clearing films")
    if stop:
        return stop
    Film.query.filter_by(poll_id=poll_id).delete()
    db.session.commit()
    flash("All films cleared.", "success")
    return redirect(url_for("admin_poll", poll_id=poll_id))


@app.errorhandler(400)
def bad_request(e):
    return render_template("error.html", title="That didn't go through",
        message="The page was open too long or cookies are blocked. Go back, reload the page and try again."), 400


@app.errorhandler(404)
def not_found(e):
    return render_template("error.html", title="Page not found",
        message="Check the link on your slip, or ask the organizer for the voting link."), 404


# ── Init ──────────────────────────────────────────────────────────────────────

with app.app_context():
    upgrade_schema()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=False)
