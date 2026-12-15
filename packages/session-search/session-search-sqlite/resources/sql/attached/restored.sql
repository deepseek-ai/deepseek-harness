-- Find one archived segment whose payload is available again.
SELECT p.segment_id FROM pending_cold AS p WHERE NOT EXISTS (SELECT 1 FROM persist.cold_segments AS c WHERE c.segment_id = p.segment_id) LIMIT 1;
