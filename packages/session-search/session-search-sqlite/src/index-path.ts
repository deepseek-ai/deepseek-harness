/** Cache locations for derived Session search indexes. @module */
import { createHash } from 'node:crypto'
import { dshCachePath } from '@deepseek-ai/dsh-home-paths'
import type { SearchSource } from './index.ts'

/**
 * Select the disposable index of a store and its indexed text format.
 * @param source - how the search provider reads Sessions.
 * @param persistenceId - stable persistence identifier or absolute attached database locator.
 * @param optionsKey - versioned extraction settings of the derived index.
 * @returns a shared cache file, or a private in-memory database for an unidentified store.
 */
export function defaultIndexPath(source: SearchSource, persistenceId: string | undefined, optionsKey: string): string {
  if (persistenceId === undefined) return ':memory:'
  const key = createHash('sha256').update(JSON.stringify([source, persistenceId, optionsKey])).digest('hex')
  return dshCachePath('session-search', `${key}.sqlite`)
}
