-- Check whether an index writer still owns a live suffix.
SELECT pid FROM writers WHERE instance = ?;
