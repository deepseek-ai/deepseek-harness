-- Remove paths that refer to a disappearing document owner.
DELETE FROM paths WHERE owner = ?;
