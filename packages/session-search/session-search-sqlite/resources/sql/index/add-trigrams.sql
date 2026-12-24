-- Index folded trigrams using the document id as the posting id.
INSERT INTO docs_fts (rowid, text) VALUES (?, ?);
