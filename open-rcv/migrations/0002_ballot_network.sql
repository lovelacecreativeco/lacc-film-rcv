-- Open mode: a hashed network id per ballot, for the per-network rate cap. Never the raw IP.
ALTER TABLE ballot ADD COLUMN net TEXT;
CREATE INDEX ix_ballot_net ON ballot (poll_id, net, submitted_at);
