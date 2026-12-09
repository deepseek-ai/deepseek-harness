-- Read the highest stored events below the backfill frontier, so a build that has not
-- finished still holds recent history; everything above the frontier is indexed.
SELECT e.event_no, e.segment_id, e.seq, e.type, e.time, e.codec, e.data
FROM persist.events AS e
WHERE e.event_no < ? AND e.type IN (SELECT value FROM json_each(?))
ORDER BY e.event_no DESC
LIMIT ?;
