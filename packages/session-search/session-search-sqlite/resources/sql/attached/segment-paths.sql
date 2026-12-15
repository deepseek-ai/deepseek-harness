-- Read the contributing segments and exclusive sequence limits for a Session.
SELECT member_id, end_seq FROM persist.segment_paths WHERE segment_id = ?;
