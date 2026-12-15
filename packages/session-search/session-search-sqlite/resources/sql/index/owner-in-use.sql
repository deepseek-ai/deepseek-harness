-- Keep documents that another indexed Session still references.
SELECT 1 AS present FROM paths WHERE owner = ? LIMIT 1;
