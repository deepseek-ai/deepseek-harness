-- Avoid indexing an event twice after a targeted read.
SELECT 1 AS present FROM docs WHERE owner = ? AND seq = ? LIMIT 1;
