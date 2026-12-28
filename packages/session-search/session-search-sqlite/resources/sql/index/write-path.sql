-- Set the exclusive history end for one Session and document owner.
INSERT OR REPLACE INTO paths (owner, session_key, end_seq) VALUES (?, ?, ?);
