-- The posting table is selected by query type. The query and depth are bound values.
SELECT posting.rowid AS doc_id
FROM {{table}} AS posting CROSS JOIN docs AS ranked ON ranked.doc_id = posting.rowid
WHERE {{table}} MATCH ?
ORDER BY ranked.time DESC, ranked.doc_id DESC LIMIT ?;
