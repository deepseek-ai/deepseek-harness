-- Score one Session’s visible fields and return one extra hit to detect overflow.
WITH h AS MATERIALIZED (
  SELECT d.doc_id, d.seq, d.time, d.field, d.text, search_score(d.text, d.field) AS score
  FROM paths AS p CROSS JOIN docs AS d ON d.owner = p.owner AND d.seq < p.end_seq
  WHERE p.session_key = ? AND d.field IN (SELECT value FROM json_each(?))/*ranges*/
    AND (d.field != 0 OR d.doc_id = (SELECT doc_id FROM titles WHERE session_key = p.session_key)))
SELECT doc_id, seq, time, field, text, score FROM h WHERE score >= 0 ORDER BY score DESC, seq ASC LIMIT ?;
