-- Store original text or a compressed payload and assign its posting id.
INSERT INTO docs (owner, seq, time, field, text) VALUES (?, ?, ?, ?, ?);
