-- Detect any archived history still visible to an indexed Session.
SELECT 1 AS present FROM pending_cold AS c JOIN paths AS p ON p.owner = c.segment_id WHERE c.first_seq < p.end_seq LIMIT 1;
