-- Advance one cursor in the same transaction as its indexed data.
UPDATE search_meta SET cursors = json_set(cursors, ?, ?) WHERE singleton = 1;
