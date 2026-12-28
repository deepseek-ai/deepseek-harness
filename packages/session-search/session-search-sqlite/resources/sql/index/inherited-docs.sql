-- Copy only inherited events not already available through another path.
SELECT d.seq, d.time, d.field, d.text FROM docs AS d
WHERE d.owner = ? AND d.seq < ? AND NOT EXISTS (SELECT 1 FROM paths AS p
  JOIN docs AS held ON held.owner = p.owner AND held.seq = d.seq AND held.seq < p.end_seq
  WHERE p.session_key = ? AND p.owner <> ?)
ORDER BY d.doc_id;
