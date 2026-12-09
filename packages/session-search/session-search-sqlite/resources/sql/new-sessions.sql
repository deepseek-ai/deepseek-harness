-- Read Sessions stored after the last observed session_key.
SELECT s.session_key, s.session_id, s.cwd, s.created_at, s.origin, s.parent_session, s.head_segment_id
FROM persist.sessions AS s
WHERE s.session_key > ?
ORDER BY s.session_key ASC
LIMIT ?;
