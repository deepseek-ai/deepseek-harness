-- Read identity and the high-water mark for rollback detection.
SELECT source_tag, options_key, coalesce(json_extract(cursors, '$.event'), 0) AS event
FROM search_meta WHERE singleton = 1;
