-- Read a named cursor, defaulting to zero on first use.
SELECT coalesce(json_extract(cursors, '$.' || ?), 0) AS value FROM search_meta WHERE singleton = 1;
