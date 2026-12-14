import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { auditDocBudgets, countWords, discoverAgentsDocs } from './verify-doc-budgets.ts'

const BASE_MANIFEST: Record<string, { target: number; ceiling: number }> = {
  '.github/AGENTS.md': { target: 20, ceiling: 20 },
  'AGENTS.md': { target: 20, ceiling: 20 },
  'docs/AGENTS.md': { target: 20, ceiling: 20 },
  'snapshots/AGENTS.md': { target: 20, ceiling: 20 },
}

function makeBudgetFixture(manifest: Record<string, unknown>, extraFiles: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-doc-budgets-'))
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
  const entries: Record<string, string> = {
    'AGENTS.md': 'root standing rules one two three\n',
    'docs/AGENTS.md': 'documentation rules one two\n',
    'snapshots/AGENTS.md': 'snapshot policy one two\n',
    'snapshots/session/case-a/workspace/AGENTS.md': 'fixture workspace instructions\n',
    'worktrees/review/AGENTS.md': 'ignored worktree instructions\n',
    '.worktrees/scratch/AGENTS.md': 'ignored hidden worktree instructions\n',
    '.agents/worktrees/branch/AGENTS.md': 'ignored agent worktree instructions\n',
    '.github/AGENTS.md': 'workflow rules one two\n',
    'scripts/doc-budgets.manifest.json': `${JSON.stringify(manifest, null, 2)}\n`,
    ...extraFiles,
  }
  for (const [rel, content] of Object.entries(entries)) {
    const abs = join(dir, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }
  // Symlinked CLAUDE.md and symlinked AGENTS.md must not require separate manifest entries.
  symlinkSync('AGENTS.md', join(dir, 'CLAUDE.md'))
  mkdirSync(join(dir, 'linked'), { recursive: true })
  symlinkSync('../AGENTS.md', join(dir, 'linked/AGENTS.md'))
  return dir
}

describe('verify-doc-budgets', () => {
  it('counts whitespace-delimited words consistently with wc -w', () => {
    expect(countWords('')).toBe(0)
    expect(countWords('   \n\t  ')).toBe(0)
    expect(countWords('one two\nthree\tfour')).toBe(4)
  })

  it('discovers real non-fixture AGENTS.md files across dot-directories while excluding symlinks, worktrees, and snapshot fixtures', () => {
    const dir = makeBudgetFixture(BASE_MANIFEST)
    expect(discoverAgentsDocs(dir)).toEqual([
      '.github/AGENTS.md',
      'AGENTS.md',
      'docs/AGENTS.md',
      'snapshots/AGENTS.md',
    ])
  })

  it('passes on a valid fixture repository and on the real repository', () => {
    const dir = makeBudgetFixture(BASE_MANIFEST)
    const fixtureAudit = auditDocBudgets(dir)
    expect(fixtureAudit.failures).toEqual([])
    expect(fixtureAudit.checked).toBe(4)

    const realAudit = auditDocBudgets(resolve(import.meta.dirname, '..'))
    expect(realAudit.failures).toEqual([])
    expect(realAudit.checked).toBeGreaterThanOrEqual(18)
  })

  it('rejects missing budgeted files', () => {
    const dir = makeBudgetFixture({
      ...BASE_MANIFEST,
      'docs/deleted.md': { target: 50, ceiling: 50 },
    })
    const audit = auditDocBudgets(dir)
    expect(audit.failures).toHaveLength(1)
    expect(audit.failures[0]).toContain('docs/deleted.md: budgeted file does not exist')
  })

  it('rejects bad manifest values and target > ceiling', () => {
    const dir = makeBudgetFixture({
      '.github/AGENTS.md': { target: 0, ceiling: 20 },
      'AGENTS.md': { target: 30, ceiling: 20 },
      'docs/AGENTS.md': { target: 10, ceiling: 12.5 },
      'snapshots/AGENTS.md': 100,
    })
    const audit = auditDocBudgets(dir)
    expect(audit.failures).toEqual([
      '.github/AGENTS.md: target must be a positive integer, got 0',
      'AGENTS.md: target (30) must be less than or equal to ceiling (20)',
      'docs/AGENTS.md: ceiling must be a positive integer, got 12.5',
      'snapshots/AGENTS.md: entry must be a { target, ceiling } object, got 100',
    ])
  })

  it('rejects over-ceiling documents', () => {
    const dir = makeBudgetFixture({
      ...BASE_MANIFEST,
      'AGENTS.md': { target: 3, ceiling: 4 },
    })
    const audit = auditDocBudgets(dir)
    expect(audit.failures).toHaveLength(1)
    expect(audit.failures[0]).toContain('AGENTS.md: 6 words exceeds the 4-word ceiling (target 3)')
  })

  it('rejects unbudgeted AGENTS.md files', () => {
    const dir = makeBudgetFixture(
      BASE_MANIFEST,
      { 'packages/new-group/AGENTS.md': 'new unbudgeted standing orders\n' },
    )
    const audit = auditDocBudgets(dir)
    expect(audit.failures).toHaveLength(1)
    expect(audit.failures[0]).toContain('packages/new-group/AGENTS.md: unbudgeted AGENTS.md file')
  })

  it('rejects malformed or missing manifests', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-doc-budgets-bad-'))
    onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
    expect(auditDocBudgets(dir).failures[0]).toContain('budget manifest does not exist')

    const manifestPath = join(dir, 'scripts/doc-budgets.manifest.json')
    mkdirSync(dirname(manifestPath), { recursive: true })
    writeFileSync(manifestPath, '{not json', 'utf8')
    expect(auditDocBudgets(dir).failures[0]).toContain('manifest parse error')

    writeFileSync(manifestPath, '[]', 'utf8')
    expect(auditDocBudgets(dir).failures[0]).toContain('top-level value must be a JSON object')
  })
})
