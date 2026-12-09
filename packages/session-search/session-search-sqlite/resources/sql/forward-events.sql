-- Read events appended above the indexed top, which a descending build has not reached.
SELECT e.event_no, e.segment_id, e.seq, e.type, e.time, e.codec, e.data
FROM persist.events AS e
WHERE e.event_no > ? AND e.type IN (SELECT value FROM json_each(?))
ORDER BY e.event_no ASC
LIMIT ?;
