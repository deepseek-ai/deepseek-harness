-- Register a process that may index events ahead of persistence.
INSERT INTO writers (instance, pid) VALUES (?, ?);
