-- Find the latest event number, including the empty-store case.
SELECT coalesce(max(event_no), 0) AS n FROM persist.events;
