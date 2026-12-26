/** Git source metadata for checkout evidence exports. */
import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readCheckoutSource } from './export-api-evidence.ts'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))
vi.mock('@deepseek-ai/dsh-typert-api-extractor', () => ({
  extractApiEvidence: vi.fn(), PreviewSnapshot: vi.fn(), readOfficialAssembly: vi.fn(),
}))
vi.mock('./local-bundle-registry.ts', () => ({ readWorkspacePackages: vi.fn() }))

const root = '/fixture/checkout'
const commit = 'a'.repeat(40)
const git = vi.mocked(execFileSync)

afterEach(() => { git.mockReset() })

describe('readCheckoutSource', () => {
  it('reports clean HEAD from Git without requiring a commit argument', () => {
    git.mockReturnValueOnce(`${commit}\n`).mockReturnValueOnce('')

    expect(readCheckoutSource(root)).toEqual({ commit, dirty: false })
    expect(git.mock.calls).toEqual([
      ['git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }],
      ['git', ['-C', root, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }],
    ])
  })

  it.each([
    ['staged', 'M  tracked.ts\n'],
    ['unstaged', ' M tracked.ts\n'],
    ['untracked', '?? new.ts\n'],
  ])('reports %s changes as dirty for a local export', (_kind, status) => {
    git.mockReturnValueOnce(`${commit}\n`).mockReturnValueOnce(status)

    expect(readCheckoutSource(root)).toEqual({ commit, dirty: true })
    expect(git).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['staged', 'M  tracked.ts\n'],
    ['unstaged', ' M tracked.ts\n'],
    ['untracked', '?? new.ts\n'],
  ])('rejects %s changes when an exact commit export is requested', (_kind, status) => {
    git.mockReturnValueOnce(`${commit}\n`).mockReturnValueOnce(status)
    expect(() => readCheckoutSource(root, commit)).toThrow('The checkout has uncommitted changes')
    expect(git).toHaveBeenCalledTimes(2)
  })

  it('accepts an exact commit export from a clean checkout', () => {
    git.mockReturnValueOnce(`${commit}\n`).mockReturnValueOnce('')
    expect(readCheckoutSource(root, commit)).toEqual({ commit, dirty: false })
  })

  it('rejects a requested commit that differs from HEAD before reading status', () => {
    git.mockReturnValueOnce(`${commit}\n`)

    expect(() => readCheckoutSource(root, 'b'.repeat(40)))
      .toThrow('The checkout no longer matches the requested commit')
    expect(git).toHaveBeenCalledTimes(1)
  })

  it('propagates a Git HEAD failure without reading status', () => {
    const error = new Error('git rev-parse failed')
    git.mockImplementationOnce(() => { throw error })

    expect(() => readCheckoutSource(root)).toThrow(error)
    expect(git).toHaveBeenCalledTimes(1)
  })

  it('propagates a Git status failure rather than reporting a clean checkout', () => {
    const error = new Error('git status failed')
    git.mockReturnValueOnce(`${commit}\n`).mockImplementationOnce(() => { throw error })

    expect(() => readCheckoutSource(root, commit)).toThrow(error)
    expect(git).toHaveBeenCalledTimes(2)
  })
})
