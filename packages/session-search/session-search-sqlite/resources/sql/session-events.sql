-- Read one Session's stored events that the build has not read: those below the backfill
-- frontier and those above the forward cursor, for a single-Session query.
SELECT e.event_no, e.segment_id, e.seq, e.type, e.time, e.codec, e.data
FROM persist.session_events AS e
WHERE e.session_id = ? AND (e.event_no < ? OR e.event_no > ?) AND e.type IN (SELECT value FROM json_each(?))
ORDER BY e.event_no ASC;
