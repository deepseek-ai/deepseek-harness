-- Look up a single stored Session without scanning all headers.
SELECT session_key, session_id, cwd, created_at, origin, parent_session, head_segment_id
FROM persist.sessions WHERE session_id = ?;
