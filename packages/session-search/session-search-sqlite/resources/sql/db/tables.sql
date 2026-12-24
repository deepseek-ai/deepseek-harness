-- List owned tables before accepting or rebuilding an index.
SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name;
