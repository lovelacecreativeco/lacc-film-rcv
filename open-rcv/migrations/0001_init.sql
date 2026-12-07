-- OpenRCV schema. Times are Unix milliseconds (UTC).

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE code_book (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE poll (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  is_open         INTEGER NOT NULL DEFAULT 0,
  results_visible INTEGER NOT NULL DEFAULT 0,
  require_code    INTEGER NOT NULL DEFAULT 0,
  shuffle         INTEGER NOT NULL DEFAULT 1,
  closed_at       INTEGER,
  book_id         INTEGER REFERENCES code_book(id),
  require_pin     INTEGER NOT NULL DEFAULT 0,
  room_pin        TEXT,
  require_scan    INTEGER NOT NULL DEFAULT 0,
  room_key        TEXT,
  door_code       TEXT,
  door_expires    INTEGER,
  screen_key      TEXT,
  top_n           INTEGER NOT NULL DEFAULT 5,
  wrong_codes     INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL
);

-- One thing to vote for: a film, a song, a pitch. Field labels come from the brand.
CREATE TABLE entry (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  poll_id        INTEGER NOT NULL REFERENCES poll(id) ON DELETE CASCADE,
  title          TEXT NOT NULL,
  creator        TEXT NOT NULL DEFAULT '',   -- LACC: student
  category       TEXT NOT NULL DEFAULT '',   -- LACC: class (gets a color)
  tags           TEXT NOT NULL DEFAULT '',   -- LACC: genre, comma separated
  detail1        TEXT NOT NULL DEFAULT '',   -- LACC: professor
  detail2        TEXT NOT NULL DEFAULT '',   -- LACC: semester
  sort_order     INTEGER NOT NULL DEFAULT 0,
  source         TEXT NOT NULL DEFAULT '',   -- "1st place, Fall showcase" for imported winners
  source_poll_id INTEGER,
  source_entry_id INTEGER,
  created_at     INTEGER NOT NULL
);
CREATE INDEX ix_entry_poll ON entry (poll_id, sort_order, id);

CREATE TABLE ballot_code (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id    INTEGER NOT NULL REFERENCES code_book(id) ON DELETE CASCADE,
  code       TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  printed_at INTEGER
);
CREATE INDEX ix_code_book ON ballot_code (book_id);

-- A code in one poll: when its ballot was first opened, and when it voted.
CREATE TABLE code_use (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  code_id   INTEGER NOT NULL REFERENCES ballot_code(id) ON DELETE CASCADE,
  poll_id   INTEGER NOT NULL REFERENCES poll(id) ON DELETE CASCADE,
  opened_at INTEGER,
  used_at   INTEGER,
  UNIQUE (code_id, poll_id)
);

CREATE TABLE ballot (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  poll_id      INTEGER NOT NULL REFERENCES poll(id) ON DELETE CASCADE,
  voter_token  TEXT NOT NULL,
  ranking      TEXT NOT NULL,              -- JSON list of entry ids, best first
  submitted_at INTEGER NOT NULL,
  code_id      INTEGER REFERENCES ballot_code(id),
  device_id    TEXT,
  voided       INTEGER NOT NULL DEFAULT 0,
  voided_at    INTEGER,
  scan_nonce   TEXT,
  UNIQUE (poll_id, voter_token)
);
CREATE UNIQUE INDEX uq_ballot_scan ON ballot (poll_id, scan_nonce);
CREATE UNIQUE INDEX uq_ballot_code ON ballot (poll_id, code_id);
CREATE INDEX ix_ballot_poll ON ballot (poll_id, submitted_at);

-- Wrong guesses (codes, PINs, admin password) for rate limits. Old rows are pruned.
CREATE TABLE hit (
  bucket TEXT NOT NULL,
  at     INTEGER NOT NULL
);
CREATE INDEX ix_hit ON hit (bucket, at);
