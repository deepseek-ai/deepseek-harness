/** The seam owns the `fileReferences` Remote namespace and delegates to its provider. */
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { describe, expect, it, vi } from 'vitest'
import { FileReferenceService } from '../src/index.ts'
import type { FileReferenceCandidate } from '../src/types.ts'

describe('FileReferenceService', () => {
  it('exports the provider discovery member as the fileReferences Remote namespace', async () => {
    const candidates: FileReferenceCandidate[] = [{ path: 'src', kind: 'directory' }]
    const list = vi.fn((_agent: Agent, _query: string, _signal: AbortSignal) => Promise.resolve(candidates))
    class StubProvider extends FileReferenceService {
      list = list
    }
    const provider = new StubProvider(new Context())
    const agent = { id: 'target' } as Agent
    const signal = new AbortController().signal

    expect(provider.typertRemote.namespace).toBe('fileReferences')
    expect(remoteMethods(provider)).toEqual([
      { method: 'remoteList', exportName: 'list', invocation: { kind: 'direct' } },
    ])
    await expect(provider.remoteList(agent, 'sr', signal)).resolves.toBe(candidates)
    expect(list).toHaveBeenCalledWith(agent, 'sr', signal)
  })
})
