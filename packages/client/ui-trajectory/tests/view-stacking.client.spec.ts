/** The Trajectory view keeps its sticky toolbar below the Conversation tab row's active bar. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../src/client/views.module.css', import.meta.url), 'utf8')

describe('trajectory view stacking', () => {
  it('isolates the view root so the sticky toolbar z-index stays inside it', () => {
    expect(css.match(/^\.root\s*\{([^}]*)\}/m)?.[1]).toContain('isolation: isolate')
  })
})
