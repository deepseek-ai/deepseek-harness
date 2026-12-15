-- Detect archive bookkeeping in stores from different schema versions.
SELECT 1 AS present FROM persist.sqlite_master WHERE type = 'table' AND name = 'cold_segments';
