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
