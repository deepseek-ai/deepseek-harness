/** The Statistics view keeps its sticky header below the Conversation tab row's active bar. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../src/client/stats.module.css', import.meta.url), 'utf8')

describe('stats view stacking', () => {
  it('isolates the view root so the sticky header z-index stays inside it', () => {
    expect(css.match(/^\.root\s*\{([^}]*)\}/m)?.[1]).toContain('isolation: isolate')
  })
})
