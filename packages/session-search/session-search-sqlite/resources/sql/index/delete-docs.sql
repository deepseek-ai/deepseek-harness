-- Delete the replaced sequence interval of one document owner.
DELETE FROM docs WHERE owner = ? AND seq >= ? AND seq < ?;
