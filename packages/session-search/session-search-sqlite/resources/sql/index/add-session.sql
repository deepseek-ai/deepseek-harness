-- Register immutable Session metadata without changing an existing key.
INSERT INTO sessions (session_key, session_id, cwd, created_at, origin, parent_session) VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT (session_id) DO NOTHING;
