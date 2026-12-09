-- Disposable search index owned by @deepseek-ai/dsh-session-search-sqlite.
-- Text lives in `docs`, as UTF-8 text or, when long, a Zstandard frame. `docs_fts` holds
-- trigram postings of its folded form; `cjk_fts` holds the CJK bigrams that trigrams cannot cover.

CREATE TABLE IF NOT EXISTS search_meta (
  singleton   INTEGER PRIMARY KEY CHECK (singleton = 1),
  source_tag  TEXT NOT NULL,
  options_key TEXT NOT NULL,
  cursors     TEXT NOT NULL
) STRICT;

-- Immutable header facts of each indexed Session.
CREATE TABLE IF NOT EXISTS sessions (
  session_key    INTEGER PRIMARY KEY,
  session_id     TEXT NOT NULL UNIQUE,
  cwd            TEXT,
  created_at     INTEGER NOT NULL,
  origin         TEXT,
  parent_session TEXT
) STRICT;

-- A Session's history: the docs of `owner` with seq below `end_seq`.
CREATE TABLE IF NOT EXISTS paths (
  owner       INTEGER NOT NULL,
  session_key INTEGER NOT NULL,
  end_seq     INTEGER NOT NULL,
  PRIMARY KEY (owner, session_key)
) STRICT, WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS paths_by_session ON paths (session_key, owner);

-- One row per searchable field of one event; field 0 is a title and has no postings.
CREATE TABLE IF NOT EXISTS docs (
  doc_id INTEGER PRIMARY KEY,
  owner  INTEGER NOT NULL,
  seq    INTEGER NOT NULL,
  time   INTEGER NOT NULL,
  field  INTEGER NOT NULL,
  text   ANY NOT NULL
) STRICT;

-- Candidate reads walk the newest texts first, so a query that runs while the build
-- is still going answers from the part of the history the build reached first.
CREATE INDEX IF NOT EXISTS docs_by_recency ON docs (time DESC, doc_id DESC);

CREATE INDEX IF NOT EXISTS docs_by_owner ON docs (owner, seq);

-- Latest title of each Session, derived from title docs along its paths.
CREATE TABLE IF NOT EXISTS titles (
  session_key INTEGER PRIMARY KEY,
  doc_id      INTEGER NOT NULL
) STRICT;

CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
  text,
  content = '',
  contentless_delete = 1,
  detail = 'none',
  tokenize = 'trigram case_sensitive 1'
);

CREATE VIRTUAL TABLE IF NOT EXISTS cjk_fts USING fts5(
  grams,
  content = '',
  contentless_delete = 1,
  detail = 'none',
  tokenize = 'unicode61 remove_diacritics 0'
);

-- Source bookkeeping: Segments archived before indexing (SQLite store) and per-Session progress (persistence).
CREATE TABLE IF NOT EXISTS pending_cold (
  segment_id INTEGER PRIMARY KEY,
  first_seq  INTEGER NOT NULL
) STRICT;

-- `live_writer` names the instance whose live events took `indexed_count` past the stored log it last read.
CREATE TABLE IF NOT EXISTS stored_sessions (
  session_key   INTEGER PRIMARY KEY,
  revision      TEXT NOT NULL,
  stored_count  INTEGER NOT NULL,
  prefix_hash   TEXT NOT NULL,
  header_hash   TEXT NOT NULL,
  indexed_count INTEGER NOT NULL,
  inherited     INTEGER NOT NULL,
  live_writer   TEXT
) STRICT;

-- Open provider instances and their process IDs on this host; a live tail names its writer here.
CREATE TABLE IF NOT EXISTS writers (
  instance TEXT PRIMARY KEY,
  pid      INTEGER NOT NULL
) STRICT;
