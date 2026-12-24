-- Copy inherited history before removing its owner, parents first.
SELECT session_key, end_seq FROM paths WHERE owner = ? AND session_key <> ? ORDER BY session_key;
