-- Clear the title pointer when no title survives.
DELETE FROM titles WHERE session_key = ?;
