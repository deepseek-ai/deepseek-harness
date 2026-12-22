/** Branch labels shared by the Host and the Client. */
import { describe, expect, it } from 'vitest'
import { branchLabel } from '../src/branch-name.ts'

describe('branchLabel', () => {
  it('drops the prefix of a full local or remote-tracking branch name and keeps any other revision', () => {
    expect(branchLabel('refs/heads/fix/login')).toBe('fix/login')
    expect(branchLabel('refs/remotes/origin/main')).toBe('origin/main')
    expect(branchLabel('main')).toBe('main')
    expect(branchLabel('refs/heads/')).toBe('refs/heads/')
    expect(branchLabel('refs/tags/v1')).toBe('refs/tags/v1')
  })
})
