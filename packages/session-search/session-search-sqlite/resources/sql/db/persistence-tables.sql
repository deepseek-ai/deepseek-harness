-- Check the attached store before reading any Session history.
SELECT name FROM persist.sqlite_master WHERE type = 'table';
