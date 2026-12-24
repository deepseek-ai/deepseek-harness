-- Store the winning title pointer for a Session.
INSERT INTO titles (session_key, doc_id) VALUES (?, ?) ON CONFLICT (session_key) DO UPDATE SET doc_id = excluded.doc_id;
