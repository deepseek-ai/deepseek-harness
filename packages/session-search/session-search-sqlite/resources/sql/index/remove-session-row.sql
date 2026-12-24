-- Remove a Session row from a table selected by the writer.
DELETE FROM {{table}} WHERE session_key = ?;
