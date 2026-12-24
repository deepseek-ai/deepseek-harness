-- Score current titles after applying Session and event filters.
WITH h AS MATERIALIZED (
  SELECT s.session_key, s.session_id, s.cwd, s.created_at, s.parent_session, d.doc_id, d.seq, d.time, d.field, search_score(d.text, d.field) AS score
  FROM titles AS t CROSS JOIN docs AS d ON d.doc_id = t.doc_id CROSS JOIN sessions AS s ON s.session_key = t.session_key
  WHERE /*sessions*//*ranges*/)
SELECT * FROM h WHERE score >= 0;
