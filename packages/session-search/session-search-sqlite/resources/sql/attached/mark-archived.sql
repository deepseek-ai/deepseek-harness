-- Track the earliest missing sequence in an archived segment.
INSERT INTO pending_cold (segment_id, first_seq) VALUES (?, ?)
ON CONFLICT (segment_id) DO UPDATE SET first_seq = min(first_seq, excluded.first_seq);
