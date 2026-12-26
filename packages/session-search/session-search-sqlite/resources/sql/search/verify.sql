-- Verify each candidate once before matching it to its Session and forks.
WITH h AS MATERIALIZED (
  SELECT d.doc_id, d.owner, d.seq, d.time, d.field, search_score(d.text, d.field) AS score
  FROM (SELECT value AS doc_id FROM json_each(?)) AS w CROSS JOIN docs AS d ON d.doc_id = w.doc_id
  WHERE d.field IN (SELECT value FROM json_each(?))/*ranges*/)
SELECT s.session_key, s.session_id, s.cwd, s.created_at, s.parent_session, h.doc_id, h.seq, h.time, h.field, h.score
FROM h CROSS JOIN paths AS p ON p.owner = h.owner AND h.seq < p.end_seq
CROSS JOIN sessions AS s ON s.session_key = p.session_key
WHERE h.score >= 0 AND /*sessions*/;
