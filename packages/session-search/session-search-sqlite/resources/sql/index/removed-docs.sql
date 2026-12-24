-- Identify postings to remove before deleting their source documents.
SELECT doc_id, field FROM docs WHERE owner = ? AND seq >= ? AND seq < ?;
