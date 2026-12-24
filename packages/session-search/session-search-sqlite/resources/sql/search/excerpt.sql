-- Read the matching text and the latest title in that order.
SELECT d.doc_id, d.text FROM docs AS d WHERE d.doc_id = ?
UNION ALL SELECT d.doc_id, d.text FROM titles AS t JOIN docs AS d ON d.doc_id = t.doc_id WHERE t.session_key = ?;
