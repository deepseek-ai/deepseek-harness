-- Continue a short-term scan by recency without using a growing offset.
SELECT doc_id, time FROM docs
WHERE (time, doc_id) < (?, ?) ORDER BY time DESC, doc_id DESC LIMIT ?;
