/** Consumer-local command wrapping and collapsed summary declarations; jsdom has no layout. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/tool/components/ToolRow.module.css', import.meta.url)), 'utf8')
/** Declarations only: the sheet's prose names the properties it explains. */
const declarationText = css.replace(/\/\*[\s\S]*?\*\//g, ' ')

function declarations(selector: string, sheet = declarationText): string[] {
  // Anchored at a rule boundary: an unanchored match would silently read a
  // compound rule that merely contains the selector (`.root:hover .summarySuffix`)
  // if one ever lands above the base rule.
  const rule = new RegExp(`(?:^|\\})\\s*\\${selector}\\s*\\{([^{}]*)\\}`).exec(sheet)
  if (rule === null) throw new Error(`Stylesheet has no \`${selector}\` rule`)
  return (rule[1] ?? '').split(';').map(part => part.trim()).filter(Boolean)
}

describe('expanded command wrapping', () => {
  it.each([
    ['../src/client/tool/toolviews/bash-sample.module.css', '.terminal', '--dsl-terminal-command-whitespace'],
    ['../src/client/tool/toolviews/bash-sample.module.css', '.commandInput', '--dsl-command-whitespace'],
    ['../src/client/tool/components/ToolRow.module.css', '.terminalBody', '--dsl-terminal-command-whitespace'],
  ] as const)('%s opts %s into command wrapping only', (path, selector, property) => {
    const sheet = readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
    expect(declarations(selector, sheet)).toContain(`${property}: pre-wrap`)
    expect(sheet).not.toContain('--dsl-terminal-line-whitespace')
    expect(declarations('.summary', sheet)).toEqual(expect.arrayContaining([
      'white-space: nowrap', 'overflow: hidden', 'text-overflow: ellipsis',
    ]))
  })
})

describe('ToolRow.module.css summary line', () => {
  it.each([
    ['ToolRow', '../src/client/tool/components/ToolRow.module.css'],
    ['BashRow', '../src/client/tool/toolviews/bash-sample.module.css'],
  ] as const)('%s leaves row text color to the shared disclosure header', (_name, path) => {
    // The header supplies tertiary at rest and secondary on hover; a tool sheet
    // that restates a row text color, or brightens the row text on hover, would
    // pin one state against the shared process-row colors. The Inspect button
    // keeps its own solid hover fill and is not row text.
    const sheet = readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
    expect(sheet).not.toMatch(/\.(title|summary|summarySuffix)\s*\{[^{}]*\bcolor:/)
    expect(sheet).not.toMatch(/:hover\s+\.(title|summary|summarySuffix)\b/)
  })

  it('keeps the summary suffix on one line and unshrunk', () => {
    // `flex: none` stops the box shrinking, not the text wrapping: without
    // `nowrap`, a row too narrow for title + separator + suffix wraps the `+n`
    // onto a second line — the exact case the slot exists to survive.
    expect(declarations('.summarySuffix')).toEqual(expect.arrayContaining([
      'flex: none',
      'white-space: nowrap',
    ]))
  })

  it('leaves the truncation to the summary text alone', () => {
    // The suffix must never ellipsize: a clipped count reads as a smaller
    // number rather than as missing information.
    expect(declarations('.summary')).toEqual(expect.arrayContaining([
      'overflow: hidden',
      'text-overflow: ellipsis',
      'white-space: nowrap',
    ]))
    expect(declarations('.summarySuffix')).not.toEqual(expect.arrayContaining(['text-overflow: ellipsis']))
  })

  it('sizes the summary texts from the secondary content tier', () => {
    // The Settings font-size preference must reach tool-call rows, not only
    // the narration body: summary, suffix, and file link read the secondary
    // tier (one step under the body), matching think text.
    for (const selector of ['.summary', '.summarySuffix', '.fileLink']) {
      expect(declarations(selector)).toEqual(expect.arrayContaining([
        'font-size: var(--dsh-content-font-size-secondary, 13px)',
        'line-height: calc(24px + var(--dsh-content-font-delta, 0px))',
      ]))
    }
  })
})

describe('ProgramCallRow.module.css header line', () => {
  const sheet = readFileSync(fileURLToPath(new URL('../src/client/tool/components/ProgramCallRow.module.css', import.meta.url)), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')

  it('renders the sub-call count as header text rather than a capsule', () => {
    // The count is metadata beside the activity name, so it keeps the row's own type one
    // step down in tone instead of a filled control; tabular figures keep a program that
    // counts upward from shifting the description after it.
    const count = declarations('.count', sheet)
    expect(count).toEqual(expect.arrayContaining([
      'flex: none',
      'font-size: var(--dsh-content-font-size-secondary, 13px)',
      'color: var(--dsw-alias-label-caption)',
      'font-variant-numeric: tabular-nums',
    ]))
    expect(count.join('; ')).not.toMatch(/\b(background|border-radius|padding):/)
  })

  it('truncates the description and never the sub-call count or the settled state', () => {
    // The description and its detail share one line. A detail that could shrink would
    // lose width in proportion to its text, which clips a short state beside a long description.
    expect(declarations('.root .description', sheet)).toEqual(expect.arrayContaining([
      'flex: 0 1 auto', 'min-width: 0', 'overflow: hidden', 'text-overflow: ellipsis', 'white-space: nowrap',
    ]))
    expect(declarations('.detail', sheet)).toEqual(expect.arrayContaining(['flex: none', 'white-space: nowrap']))
  })
})

describe('ToolCallTree.module.css current sub-call row', () => {
  const sheet = readFileSync(fileURLToPath(new URL('../src/client/tool/ToolCallTree.module.css', import.meta.url)), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')

  it('clips the row to the height of one disclosure row', () => {
    // The dispatched view owns its own markup, so the container bounds what a collapsed program call shows.
    expect(declarations('.currentSubCall', sheet)).toEqual(expect.arrayContaining([
      'overflow: hidden', 'height: calc(24px + var(--dsh-content-font-delta, 0px))',
    ]))
  })
})
