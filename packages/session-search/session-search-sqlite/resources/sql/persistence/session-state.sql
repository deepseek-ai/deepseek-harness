-- Compare stored and live progress with the source revision.
SELECT st.session_key, st.revision, st.stored_count, st.prefix_hash, st.header_hash, st.indexed_count, st.inherited, st.live_writer
FROM sessions AS s JOIN stored_sessions AS st ON st.session_key = s.session_key WHERE s.session_id = ?;
