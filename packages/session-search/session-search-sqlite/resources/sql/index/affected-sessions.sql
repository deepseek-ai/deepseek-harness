-- Find Sessions whose current title may need recomputing.
SELECT session_key FROM paths WHERE owner = ?;
