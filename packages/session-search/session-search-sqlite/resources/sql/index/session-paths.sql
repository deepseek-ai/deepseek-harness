-- Fetch the history paths of one indexed Session.
SELECT owner, end_seq FROM paths WHERE session_key = ?;
