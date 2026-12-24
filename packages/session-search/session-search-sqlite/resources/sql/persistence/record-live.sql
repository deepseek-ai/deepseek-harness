-- Advance live progress without claiming that it is durable.
UPDATE stored_sessions SET indexed_count = max(indexed_count, ?), live_writer = ? WHERE session_key = ?;
