-- Find processes that may still be writing to this index.
SELECT DISTINCT pid FROM writers;
