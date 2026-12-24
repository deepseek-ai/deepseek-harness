-- Use a new title for all inheriting Sessions unless they have a later one.
INSERT INTO titles (session_key, doc_id)
SELECT p.session_key, ? FROM paths AS p
LEFT JOIN titles AS t ON t.session_key = p.session_key
LEFT JOIN docs AS current ON current.doc_id = t.doc_id
WHERE p.owner = ? AND ? < p.end_seq AND (current.seq IS NULL OR current.seq < ?)
ON CONFLICT (session_key) DO UPDATE SET doc_id = excluded.doc_id;
