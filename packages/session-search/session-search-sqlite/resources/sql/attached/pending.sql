-- Handle stores without a cold-segment registry.
SELECT segment_id FROM pending_cold LIMIT 1;
