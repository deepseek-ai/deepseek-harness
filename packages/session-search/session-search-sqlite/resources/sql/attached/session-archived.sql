-- Check whether archived events intersect this Session’s inherited or own history.
SELECT 1 FROM paths AS p JOIN pending_cold AS c ON c.segment_id = p.owner
WHERE p.session_key = ? AND c.first_seq < p.end_seq LIMIT 1;
