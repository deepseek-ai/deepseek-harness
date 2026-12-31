/** Host producer regression: shell results bounded by the real spill policy, observed on the tool result and the PTC dispatch log. */
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as PtcToolRegistry from '@deepseek-ai/dsh-tool-registry-ptc'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { PtcInspectableValue, PtcRuntime } from '@deepseek-ai/dsh-ptc-runtime'
import type { PtcRunRequest, PtcRunSpec, PtcRunResult } from '@deepseek-ai/dsh-ptc-runtime'
import { estimateContent } from '@deepseek-ai/dsh-token-meter/estimate'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { type SessionId } from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { type SpillLocator, SpillStore, type SaveTextSpill, type SpillRef } from '@deepseek-ai/dsh-spill'
import { brandString } from '@deepseek-ai/dsh-brand'
import * as SpillPolicy from '@deepseek-ai/dsh-spill-policy'
import { formatSpillNotice } from '@deepseek-ai/dsh-spill-policy/notice'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { describe, expect, it } from 'vitest'

const spillReference = {
  locator: brandString<SpillLocator>('/spill/shell.txt'),
  retrievalHint: 'Read the saved text.',
}

class MemorySpillStore extends SpillStore {
  readonly saves: { input: SaveTextSpill; bytes: Buffer }[] = []

  async saveText(input: SaveTextSpill): Promise<SpillRef> {
    const bytes = Buffer.from(input.content, 'utf8')
    this.saves.push({ input, bytes })
    return {
      ...spillReference,
      bytes: bytes.length,
    }
  }
}

const shellArgs = { command: 'fixture-output', description: 'Return shell output fixture' }

async function executeShell(text: string, nested: boolean, name = 'bash', maxInlineTokens = 256) {
  const ctx = new Context()
  try {
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt)
    await ctx.use(ToolRuntime)
    // The PTC registry waits for `ptcRuntime`, which the nested branch provides below.
    const registry = ctx.use((nested ? 'ptc' : 'native') === 'ptc' ? PtcToolRegistry : NativeToolRegistry)
    ctx.provide('workingDirectory', { ensure: async () => process.cwd() })
    await ctx.use(MemorySpillStore)
    await ctx.use(SpillPolicy, { maxInlineTokens })
    if (nested) {
      // The real registry and spill policy own nested output; evaluator execution has its own process suite.
      class BindingRuntime extends PtcRuntime {
        readonly language = 'typescript'
        readonly isolation = 'fixture'
        resolve(request: PtcRunRequest): PtcRunSpec {
          return { ...request, cwd: process.cwd(), timeoutMs: 120_000 }
        }
        async run(spec: PtcRunSpec): Promise<PtcRunResult> {
          const tool = spec.bindings.find(binding => binding.global === 'tools')?.functions[name]
          if (tool === undefined) throw new Error('missing fixture binding')
          const resolved = await tool(shellArgs)
          const blocks = resolved instanceof PtcInspectableValue ? resolved.value : resolved
          expect(blocks).toEqual([{ type: 'text', text }])
          return { output: [{ type: 'text', text: 'true' }] }
        }
      }
      await ctx.use(BindingRuntime)
    }
    await registry
    ctx.effect(() => ctx.tools.register(defineContentToolFixture({
      name,
      description: 'Return deterministic shell text without spawning a process.',
      parameters: {
        command: { type: 'string', required: true },
        description: { type: 'string', required: true },
      },
      async execute() { return [{ type: 'text', text }] },
    })))
    const session: SessionInterface = await createUnpublishedSession(ctx, { id: brandString<SessionId>('spill-terminal') })
    // Nested PTC registers retained-environment cleanup on the owning context.
    const agent = { ctx, session } as Agent
    const callId = brandString<ToolCallId>('shell-call')
    const result = await executeModelToolFixture(ctx, {
      callId,
      agent,
      signal: new AbortController().signal,
      name: nested ? 'run_code' : name,
      arguments: nested ? {
        code: `const blocks = await tools.${name}(${JSON.stringify(shellArgs)}); inspect(blocks[0].text === ${JSON.stringify(text)});`,
        description: 'Dispatch shell fixture through the tool pipeline',
      } : shellArgs,
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('shell fixture execution failed')
    const saves = (ctx.spillStore as MemorySpillStore).saves
    if (nested) {
      expect(result.value).toMatchObject({ logs: ['true'] })
      const dispatches = session.snapshotEvents().filter(event => event.type === 'tool/ptc-dispatch')
      expect(dispatches).toHaveLength(1)
      const dispatch = dispatches[0]!
      expect(dispatch.data.isError).toBe(false)
      return { content: dispatch.data.content, callId: dispatch.data.subCallId, saves }
    }
    expect(result.value).toEqual([{ type: 'text', text }])
    return { content: result.content, callId, saves }
  } finally {
    await ctx.fiber.dispose()
  }
}

describe.each([
  { location: 'root', nested: false },
  { location: 'nested', nested: true },
])('$location spill-policy shell result retention', ({ nested }) => {
  describe.each(['bash', 'pwsh'])('%s', (name) => {
    it.each([
      { outcome: 'nonzero exit', marker: '\n[exit code: 7]' },
      { outcome: 'terminating signal', marker: '\n[killed by signal: SIGTERM]' },
      { outcome: 'markerless output', marker: '' },
    ])('replaces a spilled $outcome result with a bounded preview and saves the original', async ({ marker }) => {
      const original = 'HEAD 雪\n'.repeat(200) + marker
      const { content, callId: spilledCallId, saves } = await executeShell(original, nested, name)
      expect(saves).toHaveLength(1)
      expect(saves[0]!.input).toMatchObject({
        owner: { sessionId: 'spill-terminal' },
        source: { kind: 'tool', toolName: name, callId: spilledCallId, label: nested ? 'dispatch' : 'result' },
        content: original,
      })
      expect(saves[0]!.bytes).toEqual(Buffer.from(original, 'utf8'))
      expect(content).not.toEqual([{ type: 'text', text: original }])
      expect(content).toHaveLength(1)
      const preview = content[0]!
      if (preview.type !== 'text') throw new Error('expected a plain-text spill preview')
      expect(estimateContent(content)).toBeLessThanOrEqual(256)
      expect(preview.text).toContain('HEAD')
      if (marker !== '') expect(preview.text).toContain(marker)
    })

    it('emits only the formatted spill notice when no preview fits', async () => {
      const original = '雪'.repeat(1_000) + '\n[exit code: 9]'
      const notice = formatSpillNotice({ kind: 'exact', count: Buffer.byteLength(original, 'utf8') }, spillReference)
      const { content, callId: spilledCallId, saves } = await executeShell(original, nested, name, estimateContent([{ type: 'text', text: notice }]))
      expect(content).toEqual([{ type: 'text', text: notice }])
      expect(saves).toHaveLength(1)
      expect(saves[0]!.input).toMatchObject({
        owner: { sessionId: 'spill-terminal' },
        source: { kind: 'tool', toolName: name, callId: spilledCallId, label: nested ? 'dispatch' : 'result' },
        content: original,
      })
      expect(saves[0]!.bytes).toEqual(Buffer.from(original, 'utf8'))
    })

    it('retains inline terminal text when the result fits without spilling', async () => {
      const original = 'short output\n[exit code: 7]'
      const { content, saves } = await executeShell(original, nested, name)
      expect(saves).toHaveLength(0)
      expect(content).toEqual([{ type: 'text', text: original }])
    })
  })
})
