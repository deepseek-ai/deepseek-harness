-- Remove the folded text postings for one document.
DELETE FROM docs_fts WHERE rowid = ?;
