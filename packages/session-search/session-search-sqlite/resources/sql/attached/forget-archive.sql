-- Forget pending archive work after restoration or eviction.
DELETE FROM pending_cold WHERE segment_id = ?;
