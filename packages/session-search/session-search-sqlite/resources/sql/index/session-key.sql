-- Find the local key of a Session by its public id.
SELECT session_key FROM sessions WHERE session_id = ?;
