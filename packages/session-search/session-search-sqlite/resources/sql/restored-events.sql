-- Read the inline events of one restored Segment.
SELECT e.event_no, e.segment_id, e.seq, e.type, e.time, e.codec, e.data
FROM persist.events AS e
WHERE e.segment_id = ? AND e.codec IN (0, 1) AND e.type IN (SELECT value FROM json_each(?))
ORDER BY e.event_no ASC;
