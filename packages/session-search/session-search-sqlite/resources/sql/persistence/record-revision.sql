-- Commit the verified prefix and revision together with the new documents.
INSERT INTO stored_sessions (session_key, revision, stored_count, prefix_hash, header_hash, indexed_count, inherited, live_writer)
VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (session_key) DO UPDATE SET revision = excluded.revision,
stored_count = excluded.stored_count, prefix_hash = excluded.prefix_hash, indexed_count = excluded.indexed_count, live_writer = excluded.live_writer;
