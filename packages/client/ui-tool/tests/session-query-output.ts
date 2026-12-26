/**
 * Session-query tool result text shared by the two faces: the Host spec checks that the producer
 * renders exactly this text, and the Client detail specs parse it.
 */

const lines = (...text: string[]): string => text.join('\n')

const CAP_NOTE = 'Result cap reached. Narrow the query or add filters to find additional matches.'
const COVERAGE_NOTE = 'The search index covers only part of the stored history. Some matches may be missing.'
const PIPE_HIT = [
  'Session search results (1):',
  '',
  '1. Session s1 — Session one',
  '   Created: 1970-01-01T00:00:01.000Z',
  '   Parent: root',
  '   Match: seq 2 | tool-call | 1970-01-01T00:00:02.000Z',
  '   Snippet: grep needle log | head',
  '',
]

/** Recorded result text by scenario. */
export const SESSION_QUERY_OUTPUT = {
  sessionSearchCapped: lines(
    'Session search results (1):',
    '',
    '1. Session s1 — Session one',
    '   Created: 1970-01-01T00:00:01.000Z',
    '   Parent: root',
    '   Match: seq 2 | response | 1970-01-01T00:00:02.000Z',
    '   Snippet: needle',
    '',
    CAP_NOTE,
  ),
  sessionSearchIncomplete: lines(...PIPE_HIT, COVERAGE_NOTE),
  sessionSearchCappedIncomplete: lines(...PIPE_HIT, CAP_NOTE, '', COVERAGE_NOTE),
  sessionSearchEmptyIncomplete: lines('No prior session matches found.', '', COVERAGE_NOTE),
  eventSearch: lines(
    'Session s1 — Session one',
    '',
    'Event search results (2):',
    '1. seq 2 | tool-call | 1970-01-01T00:00:02.000Z',
    '   Snippet: needle',
    '2. title | title | 1970-01-01T00:00:01.000Z',
    '   Snippet: Session one',
  ),
  eventSearchIncomplete: lines(
    'Session s1 — Session one',
    '',
    'Event search results (1):',
    '1. seq 2 | tool-call | 1970-01-01T00:00:02.000Z',
    '   Snippet: grep needle log | head',
    '',
    COVERAGE_NOTE,
  ),
  eventSearchEmptyIncomplete: lines('Session s1 — Session one', '', 'No prior event matches found.', '', COVERAGE_NOTE),
  sessionTrace: lines(
    'Session s1 — Session one',
    'Created: 1970-01-01T00:00:01.000Z',
    'Availability: live, persisted',
    '',
    'Ancestors (nearest first):',
    '- none (target is a root session)',
    '',
    'Descendants:',
    '- s2 — Child | 1970-01-01T00:00:01.000Z | live, persisted',
    '  - s3 — Grandchild | 1970-01-01T00:00:01.000Z | live, persisted',
  ),
  eventTrace: lines(
    'Session s1 — Session one',
    'Target: seq 2 | tool/call | current | 1970-01-01T00:00:02.000Z',
    'Replaced by: none',
    'Replacement chain: none',
    'Events replaced by target: none',
    'Events cited directly as sources: none',
    'Direct derived events: none',
  ),
  eventRead: lines(
    'Session s1 — Session one',
    'Target event seq 2:',
    '```json',
    '{',
    '  "seq": 2,',
    '  "time": 2000,',
    '  "type": "tool/call",',
    '  "data": {',
    '    "name": "x"',
    '  }',
    '}',
    '```',
  ),
} as const
