-- Remove the short CJK postings for one document.
DELETE FROM cjk_fts WHERE rowid = ?;
