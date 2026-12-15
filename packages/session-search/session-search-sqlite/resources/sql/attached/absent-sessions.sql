-- Find removed or no longer readable source headers.
SELECT m.session_key FROM sessions AS m
LEFT JOIN persist.sessions AS p ON p.session_key = m.session_key AND p.session_id = m.session_id
WHERE p.session_key IS NULL OR p.created_at IS NULL;
