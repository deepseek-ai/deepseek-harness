/** Verify the SQL resources shipped by the search provider. @module */
import { readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SEARCH_SQL_FILES, SearchSqlFiles } from '../src/sql.ts'

describe('packaged search SQL', () => {
  it('registers every shipped resource exactly once', () => {
    const actual = readdirSync(new URL('../resources/sql/', import.meta.url), { recursive: true, encoding: 'utf8' })
      .filter(path => path.endsWith('.sql')).map(path => path.replaceAll('\\', '/')).toSorted()
    expect(SEARCH_SQL_FILES.map(name => `${name}.sql`).toSorted()).toEqual(actual)
  })

  it.each(SEARCH_SQL_FILES)('loads a documented query or template: %s', (name) => {
    const files = new SearchSqlFiles()
    const sql = files.text(name)
    expect(sql.startsWith('-- ')).toBe(true)
    expect(sql).toBe(`${sql.trim()}\n`)
    expect(sql.split('\n').some(line => line.trim() && !line.startsWith('--'))).toBe(true)
    expect(files.text(name)).toBe(sql)
  })
})
