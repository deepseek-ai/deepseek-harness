-- Restrict body rows to matching postings while retaining title candidates.
(d.field = 0 OR d.doc_id IN (SELECT rowid FROM {{table}} WHERE {{table}} MATCH ?))
