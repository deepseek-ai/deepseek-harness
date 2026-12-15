-- Keep documents referenced by a fork not yet indexed.
SELECT 1 AS present FROM persist.sessions AS s
JOIN persist.segment_paths AS sp ON sp.segment_id = s.head_segment_id
WHERE s.created_at IS NOT NULL AND sp.member_id = ? LIMIT 1;
