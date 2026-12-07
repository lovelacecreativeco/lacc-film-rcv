-- Per-person sign-in (Cloudflare Access): who owns each poll and code book, as a lower-case email.
-- NULL means nobody yet: only super admins (and the admin password) see those rows.
ALTER TABLE poll ADD COLUMN owner TEXT;
ALTER TABLE code_book ADD COLUMN owner TEXT;
CREATE INDEX ix_poll_owner ON poll (owner, created_at);
CREATE INDEX ix_book_owner ON code_book (owner, created_at);
