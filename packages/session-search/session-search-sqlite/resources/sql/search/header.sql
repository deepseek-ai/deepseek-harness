-- Read the immutable header for an individual search.
SELECT s.session_key, s.session_id, s.cwd, s.created_at, s.parent_session FROM sessions AS s WHERE s.session_id = ?;
