-- Demo data for a local look around: one open poll with eight entries.
-- Run: npm run demo   (local database only)
INSERT INTO poll (name, description, is_open, require_code, require_pin, require_scan, shuffle, top_n, room_key, created_at)
VALUES ('Spring Showcase 2026', 'Rank your favorites. You can pick up to five.', 1, 0, 0, 0, 0, 5, 'demo-room-key', strftime('%s','now') * 1000);
INSERT INTO entry (poll_id, title, creator, category, tags, detail1, detail2, sort_order, created_at) VALUES
 (last_insert_rowid(), 'Night Bus to Echo Park', 'Rosa Diaz', 'Cinema 033', 'Drama', 'Prof. Garcia', 'Spring 2026', 1, 0);
INSERT INTO entry (poll_id, title, creator, category, tags, detail1, detail2, sort_order, created_at)
 SELECT id, 'The Sound of Tiles', 'Omar Haddad', 'Cinema 002', 'Documentary', 'Prof. Kim', 'Spring 2026', 2, 0 FROM poll WHERE name = 'Spring Showcase 2026';
INSERT INTO entry (poll_id, title, creator, category, tags, detail1, detail2, sort_order, created_at)
 SELECT id, 'Paper Moon, Paper Sun', 'Mei Tanaka', 'Cinema 012', 'Comedy, Romance', 'Prof. Patel', 'Spring 2026', 3, 0 FROM poll WHERE name = 'Spring Showcase 2026';
INSERT INTO entry (poll_id, title, creator, category, tags, detail1, detail2, sort_order, created_at)
 SELECT id, 'Last Light on Vermont', 'Jordan Ellis', 'Cinema 033', 'Thriller', 'Prof. Garcia', 'Spring 2026', 4, 0 FROM poll WHERE name = 'Spring Showcase 2026';
INSERT INTO entry (poll_id, title, creator, category, tags, detail1, detail2, sort_order, created_at)
 SELECT id, 'Grandmother''s Garden', 'Priya Nair', 'Cinema 010', 'Documentary', 'Prof. Nguyen', 'Spring 2026', 5, 0 FROM poll WHERE name = 'Spring Showcase 2026';
INSERT INTO entry (poll_id, title, creator, category, tags, detail1, detail2, sort_order, created_at)
 SELECT id, 'Static', 'Sam Okafor', 'Cinema 012', 'Horror, Sci-Fi', 'Prof. Patel', 'Spring 2026', 6, 0 FROM poll WHERE name = 'Spring Showcase 2026';
INSERT INTO entry (poll_id, title, creator, category, tags, detail1, detail2, sort_order, created_at)
 SELECT id, 'Twelve Minutes of Rain', 'Lena Park', 'Cinema 002', 'Drama', 'Prof. Kim', 'Spring 2026', 7, 0 FROM poll WHERE name = 'Spring Showcase 2026';
INSERT INTO entry (poll_id, title, creator, category, tags, detail1, detail2, sort_order, created_at)
 SELECT id, 'How to Leave a Party', 'Diego Ruiz', 'Cinema 010', 'Comedy', 'Prof. Nguyen', 'Spring 2026', 8, 0 FROM poll WHERE name = 'Spring Showcase 2026';

-- A finished poll with results revealed, so the results pages have something to show.
INSERT INTO poll (name, description, is_open, results_visible, require_code, shuffle, top_n, closed_at, created_at)
VALUES ('Fall Showcase 2025', '', 0, 1, 0, 1, 3, strftime('%s','now') * 1000 - 86400000, strftime('%s','now') * 1000 - 90000000);
INSERT INTO entry (poll_id, title, creator, category, tags, sort_order, created_at)
 SELECT id, t.title, t.creator, t.cat, t.tags, t.n, 0 FROM poll,
 (SELECT 'Harbor Lights' AS title, 'Ana Lima' AS creator, 'Cinema 033' AS cat, 'Drama' AS tags, 1 AS n
  UNION ALL SELECT 'Small Hours', 'Theo Grant', 'Cinema 012', 'Thriller', 2
  UNION ALL SELECT 'The Kite Shop', 'June Park', 'Cinema 002', 'Comedy', 3
  UNION ALL SELECT 'Below Sunset Blvd', 'Marcus Bell', 'Cinema 010', 'Documentary', 4
  UNION ALL SELECT 'Signal Lost', 'Nadia Cruz', 'Cinema 033', 'Sci-Fi', 5) t
 WHERE poll.name = 'Fall Showcase 2025';
-- 23 ballots. First choices: Harbor 8, Kite 7, Small 4, Below 3, Signal 1. Signal and Below transfer, Kite wins 2nd round.
WITH e AS (SELECT title, id FROM entry WHERE poll_id = (SELECT id FROM poll WHERE name = 'Fall Showcase 2025')),
     h AS (SELECT id FROM e WHERE title = 'Harbor Lights'), s AS (SELECT id FROM e WHERE title = 'Small Hours'),
     k AS (SELECT id FROM e WHERE title = 'The Kite Shop'), b AS (SELECT id FROM e WHERE title = 'Below Sunset Blvd'),
     g AS (SELECT id FROM e WHERE title = 'Signal Lost'),
     plan(n, r) AS (VALUES
       (8, json_array((SELECT id FROM h), (SELECT id FROM s))),
       (7, json_array((SELECT id FROM k), (SELECT id FROM b))),
       (4, json_array((SELECT id FROM s), (SELECT id FROM k))),
       (3, json_array((SELECT id FROM b), (SELECT id FROM k), (SELECT id FROM h))),
       (1, json_array((SELECT id FROM g), (SELECT id FROM s)))),
     cnt(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM cnt WHERE i < 8)
INSERT INTO ballot (poll_id, voter_token, ranking, submitted_at, device_id)
 SELECT (SELECT id FROM poll WHERE name = 'Fall Showcase 2025'), lower(hex(randomblob(16))), plan.r,
        strftime('%s','now') * 1000 - 86500000 + cnt.i * 37000, lower(hex(randomblob(8)))
 FROM plan JOIN cnt ON cnt.i <= plan.n;
