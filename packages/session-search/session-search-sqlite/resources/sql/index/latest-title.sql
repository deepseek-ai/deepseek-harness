-- Pick the latest title within the exclusive path limits.
SELECT d.doc_id FROM paths AS p
JOIN docs AS d ON d.owner = p.owner AND d.seq < p.end_seq AND d.field = 0
WHERE p.session_key = ? ORDER BY d.seq DESC LIMIT 1;
