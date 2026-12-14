import { describe, expect, it } from 'vitest'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { prepareSessionSnapshotFixtureForComparison } from '@deepseek-ai/dsh-llm-replay'
import {
  type NormalizeContext,
  extractSnapshotSpillPaths,
  normalizeSessionLog,
  normalizeSessionFormatMetadata,
  normalizeSessionSnapshot,
  normalizeSessionSnapshots,
  normalizeStdout,
  scrubModelRequestBulk,
  scrubSessionSnapshot,
  scrubSystemPrompts,
  scrubToolSchemas,
  tokenizeSessionFixtureCwd,
} from '../src/normalize.ts'

/**
 * Unit tests for the pure snapshot normalizers. Live as a *.spec.ts (runs in
 * the default unit gate) and import the normalizers directly.
 */

const ctx: NormalizeContext = {
  sessionIds: ['11111111-2222-3333-4444-555555555555'],
  cwd: '/tmp/acp-snap-cwd-abc123',
}

describe('normalizeStdout', () => {
  it('rewrites JSON-RPC ids to a stable first-seen sequence', () => {
    const raw = [
      JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'initialize' }),
      JSON.stringify({ jsonrpc: '2.0', id: 42, result: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'session/new' }),
    ].join('\n')
    const out = normalizeStdout(raw, ctx)
    expect(out).toContain('"id":1')
    expect(out).toContain('"id":2')
    expect(out).not.toContain('42')
    expect(out).not.toContain('99')
  })

  it('scrubs the cwd and session id anywhere they appear', () => {
    const raw = JSON.stringify({
      jsonrpc: '2.0', method: 'session/update',
      params: { sessionId: ctx.sessionIds[0], cwd: ctx.cwd, note: `at ${ctx.cwd}/x` },
    })
    const out = normalizeStdout(raw, ctx)
    expect(out).toContain('{{sessionId}}')
    expect(out).toContain('{{cwd}}')
    expect(out).not.toContain(ctx.cwd)
    expect(out).not.toContain(ctx.sessionIds[0] as string)
  })

  it('keeps standard message identity distinct from session identity', () => {
    const raw = JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: ctx.sessionIds[0],
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          content: { type: 'text', text: 'done' },
        },
      },
    })

    const out = normalizeStdout(raw, ctx)

    expect(out).toContain('"sessionId":"{{sessionId}}"')
    expect(out).toContain('"messageId":"{{messageId}}"')
  })

  it('stabilizes path-dependent context occupancy without hiding capacity', () => {
    const raw = JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: ctx.sessionIds[0],
        update: { sessionUpdate: 'usage_update', used: 6_438, size: 1_000_000 },
      },
    })

    const frame = JSON.parse(normalizeStdout(raw, ctx)) as {
      params: { update: { used: string; size: number } }
    }

    expect(frame.params.update).toEqual({
      sessionUpdate: 'usage_update',
      used: '{{usedTokens}}',
      size: 1_000_000,
    })
  })

  it('scrubs cwd at file URI and chained-punctuation boundaries', () => {
    const raw = JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        uri: `file://${ctx.cwd}/proof.txt`,
        punctuated: `${ctx.cwd}.,`,
        dottedSegment: `${ctx.cwd}.backup`,
        dashedSegment: `${ctx.cwd}-backup`,
      },
    })
    const frame = JSON.parse(normalizeStdout(raw, ctx)) as {
      params: Record<string, string>
    }
    expect(frame.params).toEqual({
      uri: 'file://{{cwd}}/proof.txt',
      punctuated: '{{cwd}}.,',
      dottedSegment: `${ctx.cwd}.backup`,
      dashedSegment: `${ctx.cwd}-backup`,
    })
  })

  it('scrubs every filesystem spelling of the cwd longest-first', () => {
    const longCwd = String.raw`C:\Users\runneradmin\AppData\Local\Temp\acp-snapshot`
    const aliasedCtx: NormalizeContext = {
      sessionIds: [],
      cwd: String.raw`C:\Users\RUNNER~1\AppData\Local\Temp\acp-snapshot`,
      cwdAliases: [
        longCwd,
        String.raw`C:\Users\runneradmin\AppData\Local\Temp\acp`,
      ],
    }
    const raw = JSON.stringify({
      cwd: longCwd,
      path: `${longCwd}\\nested\\proof.txt`,
    })
    const frame = JSON.parse(normalizeStdout(raw, aliasedCtx)) as { cwd: string; path: string }
    expect(frame).toEqual({ cwd: '{{cwd}}', path: '{{cwd}}/nested/proof.txt' })
  })

  it('canonicalizes only cwd-rooted path separators', () => {
    const windowsCtx: NormalizeContext = {
      sessionIds: [],
      cwd: String.raw`C:\Users\runner\AppData\Local\Temp\acp-snapshot`,
    }
    const raw = JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        path: `${windowsCtx.cwd}\\nested\\proof.txt`,
        regex: String.raw`\d+\w+`,
        command: String.raw`printf "\\n"`,
      },
    })
    const frame = JSON.parse(normalizeStdout(raw, windowsCtx)) as {
      params: { path: string; regex: string; command: string }
    }
    expect(frame.params).toEqual({
      path: '{{cwd}}/nested/proof.txt',
      regex: String.raw`\d+\w+`,
      command: String.raw`printf "\\n"`,
    })
  })

  it('canonicalizes generated relative path fields and text markers without rewriting other text', () => {
    const raw = JSON.stringify({
      path: String.raw`nested\AGENTS.md`,
      content: String.raw`<path>.\nested\task.txt</path>
Additional instructions from: nested\AGENTS.md`,
      regex: String.raw`\d+\w+`,
    })
    const frame = JSON.parse(normalizeStdout(raw, { sessionIds: [], cwd: '/unused' })) as {
      path: string
      content: string
      regex: string
    }
    expect(frame).toEqual({
      path: 'nested/AGENTS.md',
      content: '<path>./nested/task.txt</path>\nAdditional instructions from: nested/AGENTS.md',
      regex: String.raw`\d+\w+`,
    })
  })

  it('can preserve native cwd-rooted separators for a platform golden', () => {
    const windowsCtx: NormalizeContext = { sessionIds: [], cwd: String.raw`C:\work\snapshot` }
    const raw = JSON.stringify({ path: `${windowsCtx.cwd}\\nested\\proof.txt` })
    const frame = JSON.parse(normalizeStdout(raw, windowsCtx, { cwdPathMode: 'native' })) as { path: string }
    expect(frame.path).toBe(String.raw`{{cwd}}\nested\proof.txt`)
  })

  it('scrubs a stray UUID not in the known list', () => {
    const raw = JSON.stringify({ jsonrpc: '2.0', method: 'x', params: { id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' } })
    expect(normalizeStdout(raw, ctx)).toContain('{{sessionId}}')
  })

  it('leaves notification frames without an id untouched in id-space', () => {
    const raw = JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: {} })
    const out = normalizeStdout(raw, ctx)
    expect(out).not.toContain('"id"')
  })

  it('stabilizes only the top-level event timestamp and spill byte count in event-read text', () => {
    const raw = JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        update: {
          sessionUpdate: 'tool_call_update',
          content: [{
            type: 'content',
            content: {
              type: 'text',
              text: 'Session prior — title\nTarget event seq 4:\n```json\n{\n  "seq": 4,\n  "time": 1784876275593,\n  "data": {\n    "time": 31337,\n    "note": "model-visible"\n  }\n}\n```\n\nAfter:\n  "time": 424242,\n  neighbor semantic text\n\n(Omitted 39387 bytes. Full formatted result stored at: /tmp/result.txt.)',
            },
          }],
        },
      },
    })
    const out = normalizeStdout(raw, ctx)
    expect(out).toContain('\\"time\\": {{eventTime}}')
    expect(out).toContain('\\"time\\": 31337')
    expect(out).toContain('\\"time\\": 424242')
    expect(out).toContain('Omitted {{eventOmittedBytes}} bytes')
    expect(out).not.toContain('1784876275593')
    expect(out).not.toContain('39387')
  })

  it('preserves event-like timestamps in unrelated output text', () => {
    const raw = JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        update: {
          sessionUpdate: 'tool_call_update',
          content: [{
            type: 'content',
            content: {
              type: 'text',
              text: 'bash output:\n```json\n{\n  "time": 1784876275593,\n  "data": {}\n}\n```\n\n(Omitted 39387 bytes. Full formatted result stored at: /tmp/result.txt.)',
            },
          }],
        },
      },
    })
    const out = normalizeStdout(raw, ctx)
    expect(out).toContain('1784876275593')
    expect(out).toContain('39387')
    expect(out).not.toContain('{{eventTime}}')
    expect(out).not.toContain('{{eventOmittedBytes}}')
  })

  it('throws on a non-JSON stdout line (the purity check)', () => {
    const raw = `${JSON.stringify({ jsonrpc: '2.0', id: 1 })}\noops a log leaked\n`
    expect(() => normalizeStdout(raw, ctx)).toThrow()
  })

  it('ignores blank lines', () => {
    const raw = `\n${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'm' })}\n\n`
    expect(() => normalizeStdout(raw, ctx)).not.toThrow()
  })
})

describe('normalizeSessionLog', () => {
  it.each([
    { format: 'full UUIDs', ids: ['bash-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bash-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'] },
    { format: 'short UUIDs', ids: ['bash-aaaaaaaaaaaaaaaa', 'bash-bbbbbbbbbbbbbbbb'] },
  ])('keeps $format distinct in single-log and single-snapshot paths', ({ ids }) => {
    const raw = [
      { type: 'session', version: 0, id: ctx.sessionIds[0], cwd: ctx.cwd, createdAt: 100 },
      { type: 'user/message', data: { text: 'Keep {{id:1}} literal.' } },
      ...ids.flatMap(jobId => [
        { type: 'job/registered', data: { jobId, startedAt: 100 } },
        { type: 'job/settled', data: { jobId, startedAt: 100, finishedAt: 200 } },
      ]),
      { type: 'tool/call', data: { arguments: JSON.stringify({ job_id: ids[0] }) } },
      { type: 'tool/result', data: { message: { content: [{ type: 'text', text: `read ${ids[0]}` }] } } },
    ].map(record => JSON.stringify(record)).join('\n') + '\n'
    for (const normalize of [normalizeSessionLog, normalizeSessionSnapshot]) {
      const output = normalize(raw, ctx)
      const jobs = output.split('\n').filter(Boolean).map(line => JSON.parse(line) as { type: string; data: { jobId: string } })
        .filter(record => record.type.startsWith('job/'))
      expect(jobs.map(record => record.data.jobId)).toEqual(['{{id:2}}', '{{id:2}}', '{{id:3}}', '{{id:3}}'])
      const call = output.split('\n').filter(Boolean).map(line => JSON.parse(line) as { type: string; data: { arguments: string } })
        .find(record => record.type === 'tool/call')
      expect(JSON.parse(call!.data.arguments)).toEqual({ job_id: '{{id:2}}' })
      expect(output).toContain('read {{id:2}}')
      expect(output).toContain('Keep {{id:1}} literal.')
      expect(normalize(output, ctx)).toBe(output)
    }
  })
  it('normalizes only message-feedback item clocks', () => {
    const item = { messageId: 'answer', version: 'version', createdAt: 123, updatedAt: 456, note: 'keep 123' }
    const input = ['feedback/message-put', 'tool/result'].map(type => JSON.stringify({ type, data: { item } })).join('\n')
    const output = normalizeSessionLog(input, ctx)
    expect(output).toContain('"createdAt":0,"updatedAt":0,"note":"keep 123"')
    expect(output).toContain('"createdAt":123,"updatedAt":456,"note":"keep 123"')
  })

  const header = (over: object) => JSON.stringify({ type: 'session', version: 0, id: 's', createdAt: 123, ...over })
  const event = (over: object) => JSON.stringify({ type: 'turn/start', seq: 1, time: 999, data: { turn: 1 }, ...over })

  it('keeps unexpected request-header fields observable in comparisons', () => {
    const request = (system: boolean) => event({
      type: 'request/header',
      data: { header: { config: { model: 'mock' }, ...(system ? { system: 'unexpected prompt' } : {}) } },
    })
    for (const normalize of [normalizeSessionLog, normalizeSessionSnapshot]) {
      const actual = normalize(`${header({})}\n${request(true)}\n`, ctx)
      expect(actual).toContain('"system":"unexpected prompt"')
      expect(actual).not.toEqual(normalize(`${header({})}\n${request(false)}\n`, ctx))
    }
  })

  it('zeroes the header createdAt', () => {
    const out = normalizeSessionLog(`${header({})}\n`, ctx)
    expect(out).toContain('"createdAt":0')
    expect(out).not.toContain('123')
  })

  it('preserves event sequence and zeroes event time', () => {
    const out = normalizeSessionLog(`${header({})}\n${event({ seq: 7, time: 999 })}\n`, ctx)
    expect(out).toContain('"time":0')
    expect(out).toContain('"seq":7')
    expect(out).not.toContain('999')
  })

  it('normalizes a projected event without adding a persistence envelope', () => {
    const projected = JSON.stringify({ type: 'turn/start', data: { turn: 1 } })
    const out = normalizeSessionLog(`${header({})}\n${projected}\n`, ctx)
    expect(JSON.parse(out.trimEnd().split('\n')[1] ?? '{}')).toStrictEqual({
      type: 'turn/start',
      data: { turn: 1 },
    })
  })

  it('scrubs cwd and session id deep inside event data', () => {
    const ev = JSON.stringify({
      type: 'tool/result', seq: 2, time: 5,
      data: { content: [{ type: 'text', text: `wrote ${ctx.cwd}/proof.txt` }] },
    })
    const out = normalizeSessionLog(`${header({ cwd: ctx.cwd })}\n${ev}\n`, ctx)
    expect(out).toContain('{{cwd}}')
    expect(out).not.toContain(ctx.cwd)
  })

  it('scrubs cwd at file URI and chained-punctuation boundaries in event data', () => {
    const ev = JSON.stringify({
      type: 'tool/result',
      seq: 2,
      time: 5,
      data: {
        uri: `file://${ctx.cwd}/proof.txt`,
        punctuated: `${ctx.cwd}.,`,
      },
    })
    const out = normalizeSessionLog(`${header({ cwd: ctx.cwd })}\n${ev}\n`, ctx)
    expect(out).toContain('file://{{cwd}}/proof.txt')
    expect(out).toContain('{{cwd}}.,')
    expect(out).not.toContain(`file://${ctx.cwd}`)
  })

  it('scrubs random local spill paths under the snapshot cwd', () => {
    const ev = JSON.stringify({
      type: 'tool/result', seq: 2, time: 5,
      data: {
        content: [{
          type: 'text',
          text: `Full formatted result stored at: ${ctx.cwd}/.spill/session-c22bc3f1d2af/8a7b6c5d4e3f-bash.txt. Use read with offset/limit, or grep this path to search within it.`,
        }],
      },
    })
    const out = normalizeSessionLog(`${header({ cwd: ctx.cwd })}\n${ev}\n`, ctx)
    expect(out).toContain('{{spillLocator:bash.txt}}')
    expect(out).not.toContain('session-c22bc3f1d2af')
    expect(out).not.toContain('8a7b6c5d4e3f')
  })

  it('scrubs macOS /private aliases for local spill paths', () => {
    const ev = JSON.stringify({
      type: 'tool/result', seq: 2, time: 5,
      data: {
        content: [{
          type: 'text',
          text: `Full formatted result stored at: /private${ctx.cwd}/.spill/session-c22bc3f1d2af/8a7b6c5d4e3f-bash.txt. Use read with offset/limit, or grep this path to search within it.`,
        }],
      },
    })
    const out = normalizeSessionLog(`${header({ cwd: ctx.cwd })}\n${ev}\n`, ctx)
    expect(out).toContain('{{spillLocator:bash.txt}}')
    expect(out).not.toContain('/private{{spillLocator')
  })

  it('scrubs macOS /private prefix on cwd-rooted fs tool result paths', () => {
    const ev = JSON.stringify({
      type: 'tool/result', seq: 2, time: 5,
      data: {
        content: [{
          type: 'text',
          text: `The file /private${ctx.cwd}/config.txt has been updated successfully.`,
        }],
      },
    })
    const out = normalizeSessionLog(`${header({ cwd: ctx.cwd })}\n${ev}\n`, ctx)
    expect(out).toContain('{{cwd}}/config.txt')
    expect(out).not.toContain('/private{{cwd}}')
  })

  it('scrubs fixed snapshot spill paths', () => {
    const ev = JSON.stringify({
      type: 'tool/result', seq: 2, time: 5,
      data: {
        content: [{
          type: 'text',
          text: 'Full formatted result stored at: /tmp/dsh-acp-snapshot-spill/session-c22bc3f1d2af/8a7b6c5d4e3f-bash.txt. Use read with offset/limit, or grep this path to search within it.',
        }],
      },
    })
    const out = normalizeSessionLog(`${header({ cwd: ctx.cwd })}\n${ev}\n`, ctx)
    expect(out).toContain('{{spillLocator:bash.txt}}')
    expect(out).not.toContain('/tmp/dsh-acp-snapshot-spill')
  })

  it('scrubs scenario-owned snapshot spill paths', () => {
    const ev = JSON.stringify({
      type: 'tool/result', seq: 2, time: 5,
      data: {
        content: [{
          type: 'text',
          text: 'Full formatted result stored at: /tmp/dsh-acp-snap-012345678/session-c22bc3f1d2af/8a7b6c5d4e3f-bash.txt. Use read with offset/limit, or grep this path to search within it.',
        }],
      },
    })
    const out = normalizeSessionLog(`${header({ cwd: ctx.cwd })}\n${ev}\n`, ctx)
    expect(out).toContain('{{spillLocator:bash.txt}}')
    expect(out).not.toContain('/tmp/dsh-acp-snap-012345678')
  })

  it('scrubs scenario-owned snapshot spill paths with Windows drive and separators', () => {
    const ev = JSON.stringify({
      type: 'tool/result', seq: 2, time: 5,
      data: {
        content: [{
          type: 'text',
          text: String.raw`Full formatted result stored at: C:\t\dsh-acp-snap-012345678\session-c22bc3f1d2af\8a7b6c5d4e3f-bash.txt. Use read with offset/limit, or grep this path to search within it.`,
        }],
      },
    })
    const out = normalizeSessionLog(`${header({ cwd: ctx.cwd })}\n${ev}\n`, ctx)
    expect(out).toContain('{{spillLocator:bash.txt}}')
    expect(out).not.toContain('C:\\t\\dsh-acp-snap-012345678')
  })

  it('shares cwd-rooted path handling with stdout normalization', () => {
    const windowsCtx: NormalizeContext = { sessionIds: [], cwd: String.raw`C:\work\snapshot` }
    const ev = JSON.stringify({
      type: 'tool/result', seq: 2, time: 5,
      data: { path: `${windowsCtx.cwd}\\nested\\proof.txt` },
    })
    expect(normalizeSessionLog(`${header({ cwd: windowsCtx.cwd })}\n${ev}\n`, windowsCtx))
      .toContain('{{cwd}}/nested/proof.txt')
    expect(normalizeSessionLog(`${header({ cwd: windowsCtx.cwd })}\n${ev}\n`, windowsCtx, { cwdPathMode: 'native' }))
      .toContain(String.raw`{{cwd}}\\nested\\proof.txt`)
  })

  it('scrubs the session id in the header', () => {
    const out = normalizeSessionLog(`${header({ id: ctx.sessionIds[0] })}\n`, ctx)
    expect(out).toContain('{{sessionId}}')
  })

  it('zeroes a hook/result durationMs (run-to-run noise) but keeps its decision', () => {
    const ev = JSON.stringify({
      type: 'hook/result', seq: 2, time: 5,
      data: { turn: 1, point: 'UserPromptSubmit', handlerId: 'h', decision: 'block', exitCode: 2, durationMs: 37 },
    })
    const out = normalizeSessionLog(`${header({})}\n${ev}\n`, ctx)
    expect(out).toContain('"durationMs":0')
    expect(out).not.toContain('37')
    expect(out).toContain('"decision":"block"') // the decision is the behavior — kept
  })

  it('preserves a packed chunk row\'s sequence, zeroes time, and zeroes volatile dt gaps', () => {
    const row = JSON.stringify({
      type: 'text-chunks', seq0: 7, time0: 999,
      data: { turn: 1, step: 1, index: 0, dt: [212, 27, 0], texts: ['a', 'b', 'c', 'd'] },
    })
    const out = normalizeSessionLog(`${header({})}\n${row}\n`, ctx)
    expect(out).toContain('"time0":0')
    expect(out).toContain('"dt":[0,0,0]')
    expect(out).toContain('"seq0":7')
    expect(out).toContain('"texts":["a","b","c","d"]')
    expect(out).not.toContain('999')
    expect(out).not.toContain('212')
  })

  it('normalizes timing inside an embedded Assistant stream and ignores opaque members', () => {
    const event = JSON.stringify({
      type: 'assistant/attempt',
      seq: 2,
      time: 9,
      data: {
        turn: 1,
        step: 1,
        stream: [
          null,
          'opaque',
          { type: 'chunk', time: 8, chunk: { type: 'finish', reason: { kind: 'stop' } } },
          { type: 'usage', time: 7, time0: 6, dt: [5, 4], usage: { inputTokens: 1, outputTokens: 2 } },
          { type: 'chunk', time: 8, chunk: { type: 'finish', reason: { kind: 'stop' } } },
        ],
      },
    })

    const [, normalized] = normalizeSessionLog(`${header({})}\n${event}\n`, ctx)
      .trimEnd()
      .split('\n')
      .map(line => JSON.parse(line) as Record<string, unknown>)

    expect(normalized).toMatchObject({
      time: 0,
      data: {
        stream: [
          null,
          'opaque',
          { time: 0 },
          { time: 0, time0: 0, dt: [0, 0] },
          { type: 'chunk', time: 0, chunk: { type: 'finish', reason: { kind: 'stop' } } },
        ],
      },
    })
  })

  it('normalizes a headerless packed-like stream record without decoding it', () => {
    const row = JSON.stringify({ type: 'text-chunks', seq0: 1, time0: 999, data: 'not-an-object' })
    const out = normalizeSessionLog(`${row}\n`, ctx)
    expect(out).toContain('"seq0":1')
    expect(out).toContain('"time0":0')
  })

  it('leaves a non-hook event durationMs untouched (only hook/result is scrubbed)', () => {
    const ev = JSON.stringify({ type: 'tool/result', seq: 2, time: 5, data: { durationMs: 88 } })
    const out = normalizeSessionLog(`${header({})}\n${ev}\n`, ctx)
    expect(out).toContain('"durationMs":88')
  })

  it('normalizes goal lifecycle clocks without scrubbing unrelated payload timestamps', () => {
    const goal = JSON.stringify({
      type: 'goal/change',
      seq: 2,
      time: 5,
      data: { operation: 'create', createdAt: 123, updatedAt: 124 },
    })
    const cleared = JSON.stringify({
      type: 'goal/change',
      seq: 3,
      time: 6,
      data: { operation: 'clear', clearedAt: 126 },
    })
    const tool = JSON.stringify({ type: 'tool/result', seq: 4, time: 7, data: { createdAt: 125, clearedAt: 127 } })
    const goalWithoutClocks = JSON.stringify({ type: 'goal/change', seq: 5, time: 8, data: { operation: 'resume' } })
    const out = normalizeSessionLog(`${header({})}\n${goal}\n${cleared}\n${tool}\n${goalWithoutClocks}\n`, ctx)
    expect(out).toContain('"operation":"create","createdAt":0,"updatedAt":0')
    expect(out).toContain('"operation":"clear","clearedAt":0')
    expect(out).toContain('"createdAt":125,"clearedAt":127')
    expect(out).toContain('"operation":"resume"')
  })

  it('normalizes job lifecycle clocks while preserving user timestamps and uncertainty', () => {
    const input = [
      header({}),
      { type: 'job/registered', data: { startedAt: 100, jobId: 'bash-1' } },
      { type: 'job/settled', data: { startedAt: 100, finishedAt: 200, producerReported: false } },
      { type: 'job/registered', data: {} },
      { type: 'job/settled', data: null },
      { type: 'job/settled', data: 'invalid fixture remains invalid' },
      { type: 'tool/result', data: { startedAt: 300, finishedAt: 400 } },
    ].map(value => typeof value === 'string' ? value : JSON.stringify(value)).join('\n') + '\n'
    const normalized = normalizeSessionLog(input, ctx).trim().split('\n')
      .map(line => JSON.parse(line) as { data?: unknown })
    expect(normalized[1]?.data).toEqual({ startedAt: 0, jobId: 'bash-1' })
    expect(normalized[2]?.data).toEqual({ startedAt: 0, finishedAt: 0, producerReported: false })
    expect(normalized[3]?.data).toEqual({})
    expect(normalized[4]?.data).toBeNull()
    expect(normalized[5]?.data).toBe('invalid fixture remains invalid')
    expect(normalized[6]?.data).toEqual({ startedAt: 300, finishedAt: 400 })
  })

  it('normalizes subagent catalog and sidechat forked child creation clocks', () => {
    const catalog = JSON.stringify({
      type: 'subagent/catalog',
      seq: 2,
      time: 5,
      data: {
        version: 0,
        childId: 'child',
        childCreatedAt: 123,
        mode: 'one-shot',
      },
    })
    const sidechat = JSON.stringify({
      type: 'plugin:client-ui-sidechat/forked',
      seq: 3,
      time: 6,
      ignorable: true,
      data: {
        sourceId: 'parent',
        childId: 'side-child',
        childCreatedAt: 456,
      },
    })
    const out = normalizeSessionLog(`${header({})}\n${catalog}\n${sidechat}\n`, ctx)
    expect(out.match(/"childCreatedAt":0/g)).toHaveLength(2)
  })

  it('handles complete envelopes when optional normalized fields are absent', () => {
    const bareHeader = JSON.stringify({ type: 'session', id: 's' })
    const bareHook = JSON.stringify({ type: 'hook/result', seq: 2, time: 5, data: { decision: 'allow' } })
    const nullDataHook = JSON.stringify({ type: 'hook/result', seq: 3, time: 6, data: null })
    const bareCatalog = JSON.stringify({
      type: 'subagent/catalog',
      seq: 4,
      time: 7,
      data: { version: 0 },
    })
    const out = normalizeSessionLog(`${bareHeader}\n${bareHook}\n${nullDataHook}\n${bareCatalog}\n`, ctx)
    expect(out).toContain('"decision":"allow"')
    expect(out).toContain('"version":0')
    expect(out).not.toContain('durationMs')
  })
})

describe('normalizeSessionSnapshot', () => {
  it('normalizes, scrubs, and projects each parsed body record', () => {
    const raw = [
      JSON.stringify({ type: 'session', version: 0, createdAt: 123, cwd: ctx.cwd }),
      JSON.stringify({
        type: 'system/message',
        seq: 6,
        time: 998,
        data: { turn: 1, step: 1, message: { role: 'system', content: [{ type: 'text', text: `work in ${ctx.cwd}` }] } },
      }),
      JSON.stringify({
        type: 'request/header',
        seq: 7,
        time: 999,
        data: { header: { tools: [{ name: 'tool' }] } },
      }),
    ].join('\n') + '\n'
    expect(normalizeSessionSnapshot(raw, ctx)).toBe([
      JSON.stringify({ type: 'session', version: 0, createdAt: 0, cwd: '{{cwd}}' }),
      JSON.stringify({
        type: 'system/message',
        data: { turn: 1, step: 1, message: { role: 'system', content: [{ type: 'text', text: '{{system}}' }] } },
      }),
      JSON.stringify({ type: 'request/header', data: { header: { tools: '{{tools}}' } } }),
    ].join('\n') + '\n')
  })

  it('normalizes an already-projected packed row', () => {
    const raw = [
      JSON.stringify({ type: 'session', version: 0 }),
      JSON.stringify({
        type: 'text-chunks',
        data: { turn: 1, step: 1, index: 0, dt: [9, 8], texts: ['a', 'b', 'c'] },
      }),
    ].join('\n') + '\n'
    expect(normalizeSessionSnapshot(raw, ctx)).toContain('"dt":[0,0]')
  })

  it('retains historical packed-row boundaries while normalizing their timing', () => {
    const raw = [
      JSON.stringify({ type: 'session', version: 0 }),
      JSON.stringify({
        type: 'text-chunks',
        data: { turn: 1, step: 1, index: 0, dt: [4, 5], texts: ['a', 'b', 'c'] },
      }),
      JSON.stringify({
        type: 'text-chunks',
        data: { turn: 1, step: 1, index: 0, dt: [6, 7], texts: ['d', 'e', 'f'] },
      }),
    ].join('\n') + '\n'
    expect(normalizeSessionSnapshot(raw, ctx)).toBe([
      JSON.stringify({ type: 'session', version: 0 }),
      JSON.stringify({
        type: 'text-chunks',
        data: { turn: 1, step: 1, index: 0, dt: [0, 0], texts: ['a', 'b', 'c'] },
      }),
      JSON.stringify({
        type: 'text-chunks',
        data: { turn: 1, step: 1, index: 0, dt: [0, 0], texts: ['d', 'e', 'f'] },
      }),
      '',
    ].join('\n'))
  })

  it('preserves adjacent catalog facts in parent event order', () => {
    const raw = [
      JSON.stringify({ type: 'session', version: 0 }),
      JSON.stringify({ type: 'tool/call', data: { callId: 'parallel' } }),
      JSON.stringify({
        type: 'subagent/catalog',
        data: { version: 0, childId: '{{session:3}}', childCreatedAt: 123, mode: 'one-shot' },
      }),
      JSON.stringify({
        type: 'subagent/catalog',
        data: { version: 0, childId: '{{session:2}}', childCreatedAt: 124, mode: 'one-shot' },
      }),
      JSON.stringify({ type: 'tool/result', data: { callId: 'parallel' } }),
    ].join('\n') + '\n'
    const normalized = normalizeSessionSnapshot(raw, ctx)
    expect(normalized.indexOf('{{session:3}}')).toBeLessThan(normalized.indexOf('{{session:2}}'))
    expect(normalized).toContain('"childCreatedAt":0')
  })

  it('preserves malformed catalog payloads', () => {
    const raw = [
      JSON.stringify({ type: 'session', version: 0 }),
      JSON.stringify({
        type: 'subagent/catalog',
        data: { version: 0, childId: '{{session:2}}', childCreatedAt: 1, mode: 'one-shot' },
      }),
      JSON.stringify({
        type: 'subagent/catalog',
        data: { version: 0, childId: 3, childCreatedAt: 3, mode: 'one-shot' },
      }),
    ].join('\n') + '\n'
    const normalized = normalizeSessionSnapshot(raw, ctx)
    expect(normalized).toContain('{{session:2}}')
    expect(normalized).toContain('"childId":3')
  })

  it.each([
    { sources: [0, 1] },
    { sources: [0, 2] },
  ])('preserves source references and catalog order: $sources', ({ sources }) => {
    const records = [
      { type: 'session', version: 2 },
      { type: 'tool/call', data: { callId: 'parallel' } },
      { type: 'subagent/catalog', data: { childId: 'child-z', childCreatedAt: 1, version: 0, mode: 'one-shot' } },
      { type: 'subagent/catalog', data: { childId: 'child-a', childCreatedAt: 2, version: 0, mode: 'one-shot' } },
      { type: 'tool/result', data: { callId: 'parallel' }, sourceEventSeqs: sources, surfaceOp: 'append' },
    ]
    const normalized = normalizeSessionSnapshot(records.map(record => JSON.stringify(record)).join('\n'), ctx)
    expect(normalized).toBe([
      records[0],
      records[1],
      { ...records[2], data: { ...records[2]?.data, childCreatedAt: 0 } },
      { ...records[3], data: { ...records[3]?.data, childCreatedAt: 0 } },
      records[4],
    ].map(record => JSON.stringify(record)).join('\n') + '\n')
    expect(normalizeSessionSnapshot(normalized, ctx)).toBe(normalized)
  })

  it('migrates and re-packs multi-session fixtures after relationship-preserving id redaction', () => {
    const raw = [
      JSON.stringify({ type: 'session', version: 0, id: '{{session:1}}', createdAt: 0, delegationDepth: 0 }),
      JSON.stringify({ type: 'turn/start', data: { turn: 1 } }),
      JSON.stringify({ type: 'step/start', data: { turn: 1, step: 1 } }),
      JSON.stringify({
        type: 'reasoning-chunks',
        data: { turn: 1, step: 1, index: 0, dt: [1, 2], texts: ['a', 'b', 'c'] },
      }),
      JSON.stringify({
        type: 'reasoning-chunks',
        data: { turn: 1, step: 1, index: 0, dt: [3, 4], texts: ['d', 'e', 'f'] },
      }),
    ].join('\n') + '\n'
    expect(normalizeSessionSnapshots([raw], ctx)).toEqual([[
      JSON.stringify({
        type: 'session', id: '{{session:1}}', createdAt: 0, isSeeded: false, delegationDepth: 0,
      }),
      JSON.stringify({ type: 'turn/start', data: { turn: 1 } }),
      JSON.stringify({ type: 'step/start', data: { turn: 1, step: 1 } }),
      JSON.stringify({
        type: 'system/message',
        data: {
          turn: 1,
          step: 1,
          message: {
            id: 'v2-to-v3-system-590b72aa4994fd6d3c6e61bb4bf5bf2f80bae0bc7564d388378ba4f51b816fd6',
            role: 'system',
            source: { kind: 'system-prompt' },
            content: [],
          },
        },
        surfaceOp: 'append',
      }),
      JSON.stringify({
        type: 'assistant/attempt',
        data: {
          turn: 1,
          step: 1,
          stream: [{
            type: 'reasoning-chunks',
            time0: 0,
            index: 0,
            dt: [0, 0, 0, 0, 0],
            texts: ['a', 'b', 'c', 'd', 'e', 'f'],
          }],
        },
      }),
      '',
    ].join('\n')])
  })

  it('normalizes an already-projected snapshot without a released-format field', () => {
    const raw = `${JSON.stringify({
      type: 'session',
      id: '11111111-2222-3333-4444-555555555555',
      createdAt: 9,
    })}\n`

    expect(normalizeSessionSnapshots([raw], { sessionIds: [], cwd: '/unused' })).toEqual([
      `${JSON.stringify({ type: 'session', id: '{{session:1}}', createdAt: 0 })}\n`,
    ])
  })

  it('rejects an empty snapshot before classifying its released format', () => {
    expect(() => normalizeSessionSnapshots(['\n'], { sessionIds: [], cwd: '/unused' }))
      .toThrow('session snapshot must start with a session header')
  })

  it('rejects a nonempty snapshot whose first record is not a session header', () => {
    const raw = `${JSON.stringify({ type: 'turn/start', data: { turn: 1 } })}\n`
    expect(() => normalizeSessionSnapshots([raw], { sessionIds: [], cwd: '/unused' }))
      .toThrow('session snapshot must start with a session header')
  })

  function deliveryLog(version: number, deliveryVersion = version, id = 'delivery'): string {
    return [
      { type: 'session', version, id, createdAt: 1, isSeeded: false, delegationDepth: 0 },
      { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
      {
        type: 'session-log-deepseek/delivery-accepted', seq: 1, time: 2,
        data: { sessionId: id, throughSeq: 0, sessionFormatVersion: deliveryVersion },
      },
    ].map(record => JSON.stringify(record)).join('\n') + '\n'
  }

  it('compares each strictly restored input using its own native delivery generation', () => {
    const [historical, current] = normalizeSessionSnapshots(
      [deliveryLog(3), deliveryLog(SESSION_FORMAT_VERSION)], ctx, { nativeWriterOutput: true },
    )
    expect(historical).toBe(current)
    expect(current).toContain('"sessionFormatVersion":"{{sourceSessionFormatVersion}}"')
    expect(normalizeSessionSnapshot(deliveryLog(SESSION_FORMAT_VERSION), ctx))
      .toContain(`"sessionFormatVersion":${SESSION_FORMAT_VERSION}`)
  })

  it('keeps source-versus-migrated-artifact delivery comparison generation-exact by default', () => {
    const source = deliveryLog(3)
    const target = prepareSessionSnapshotFixtureForComparison(source)
    const [historical, migrated] = normalizeSessionSnapshots([source, target], ctx)
    expect(historical).toBe(migrated)
    expect(migrated).toContain('"sessionFormatVersion":3')
  })

  it('keeps a wrong native delivery generation distinguishable from historical writer output', () => {
    const [historical, staleCurrent] = normalizeSessionSnapshots(
      [deliveryLog(3), deliveryLog(SESSION_FORMAT_VERSION, 3)], ctx, { nativeWriterOutput: true },
    )
    expect(staleCurrent).not.toBe(historical)
    expect(staleCurrent).toContain('"sessionFormatVersion":3')
  })

  it('refuses source delivery claiming V4 before creating comparison tokens', () => {
    expect(() => normalizeSessionSnapshots([deliveryLog(3, 4)], ctx, { nativeWriterOutput: true }))
      .toThrow('format v3 delivery marker claims target format v4')
  })

  it('retains future delivery generations without renaming their event identity', () => {
    const source = deliveryLog(3, 99, 'recorded-session')
    const target = prepareSessionSnapshotFixtureForComparison(source)
    const marker = JSON.parse(target.trimEnd().split('\n').at(-1)!) as unknown
    expect(marker).toEqual({
      type: 'session-log-deepseek/delivery-accepted', seq: 1, time: 2,
      data: { sessionId: 'recorded-session', throughSeq: 0, sessionFormatVersion: 99 },
    })
    const [historical, migrated] = normalizeSessionSnapshots([source, target], ctx, { nativeWriterOutput: true })
    expect(historical).toBe(migrated)
    expect(historical).toContain('"sessionFormatVersion":99')
    expect(historical).not.toContain('{{sourceSessionFormatVersion}}')
  })

  it('keeps captured generations and delivery lookalikes numeric in versioned inputs', () => {
    const log = deliveryLog(SESSION_FORMAT_VERSION) + JSON.stringify({
      type: 'custom/event', seq: 2, time: 3, ignorable: true,
      data: { capturedFormatVersion: SESSION_FORMAT_VERSION, sessionFormatVersion: SESSION_FORMAT_VERSION },
    }) + '\n'
    const [normalized] = normalizeSessionSnapshots([log], ctx, { nativeWriterOutput: true })
    expect(normalized).toContain(JSON.stringify({
      capturedFormatVersion: SESSION_FORMAT_VERSION, sessionFormatVersion: SESSION_FORMAT_VERSION,
    }))
  })

  it('preserves delivery and captured-source generations without a validated source generation', () => {
    const event = (version: number): string => JSON.stringify({
      type: 'session-log-deepseek/delivery-accepted',
      data: { sessionId: 's', throughSeq: 4, sessionFormatVersion: version },
    })
    expect(normalizeSessionFormatMetadata(event(0))).toBe(event(0))
    expect(normalizeSessionFormatMetadata(event(3))).not.toBe(normalizeSessionFormatMetadata(event(0)))
  })

  it('preserves opaque generation qualifiers and their lookalikes', () => {
    const raw = [
      JSON.stringify({
        type: 'session',
        id: '11111111-2222-3333-4444-555555555555',
        createdAt: 0,
      }),
      JSON.stringify({
        type: 'session-log-deepseek/delivery-accepted',
        data: { sessionFormatVersion: 1, throughSeq: 21, otherVersion: 8 },
      }),
      JSON.stringify({
        type: 'user/message',
        data: {
          role: 'user',
          content: [],
          source: {
            kind: 'session-reference',
            form: 'recall',
            version: 1,
            references: [
              null,
              'opaque',
              [{ capturedFormatVersion: 6 }],
              { capturedFormatVersion: 1, otherVersion: 9 },
            ],
          },
        },
      }),
      JSON.stringify({
        type: 'assistant/message',
        data: {
          message: {
            role: 'assistant',
            content: [],
            source: [{ capturedFormatVersion: 7 }],
          },
        },
      }),
      JSON.stringify({
        type: 'custom/event',
        data: { capturedFormatVersion: 5, sessionFormatVersion: 4 },
        ignorable: true,
      }),
      '',
    ].join('\n')

    const [normalized] = normalizeSessionSnapshots([raw], { sessionIds: [], cwd: '/unused' })
    const [, delivery, captured, sourceLookalike, opaqueEvent] = normalized
      ?.trimEnd()
      .split('\n')
      .map(line => JSON.parse(line) as Record<string, unknown>) ?? []

    expect(delivery?.data).toEqual({ sessionFormatVersion: 1, throughSeq: 21, otherVersion: 8 })
    expect(captured?.data).toMatchObject({
      source: {
        references: [
          null,
          'opaque',
          [{ capturedFormatVersion: 6 }],
          { capturedFormatVersion: 1, otherVersion: 9 },
        ],
      },
    })
    expect(sourceLookalike?.data).toEqual({
      message: {
        role: 'assistant',
        content: [],
        source: [{ capturedFormatVersion: 7 }],
      },
    })
    expect(opaqueEvent?.data).toEqual({ capturedFormatVersion: 5, sessionFormatVersion: 4 })
  })

  it('preserves an unexpected session-reference payload instead of omitting its fields', () => {
    const raw = JSON.stringify({
      type: 'user/message',
      data: { source: { kind: 'session-reference', form: 'recall', version: 1, references: {} } },
    })
    expect(normalizeSessionFormatMetadata(raw)).toBe(raw)
  })

  it('keeps session-reference lookalikes outside Message source positions unchanged', () => {
    const lookalike = [
      JSON.stringify({ type: 'session', version: 1, id: 's', createdAt: 0, delegationDepth: 0 }),
      JSON.stringify({
        type: 'custom/event',
        data: {
          meta: {
            kind: 'session-reference',
            form: 'recall',
            version: 1,
            references: [{ capturedFormatVersion: 7 }],
          },
        },
        ignorable: true,
      }),
      '',
    ].join('\n')

    const normalized = normalizeSessionFormatMetadata(lookalike).split('\n')
    expect(JSON.parse(normalized[0] as string)).not.toHaveProperty('version')
    expect(normalized[1]).toBe(lookalike.split('\n')[1])
  })

  it('projects persisted source-event ranges back to logical seq arrays', () => {
    const raw = [
      JSON.stringify({ type: 'session', version: 0 }),
      JSON.stringify({
        type: 'assistant/message',
        sourceEventSeqs: [[1, 3], 5],
        surfaceOp: 'append',
        data: { turn: 1, step: 1 },
      }),
    ].join('\n') + '\n'
    expect(normalizeSessionSnapshot(raw, ctx)).toContain('"sourceEventSeqs":[1,2,3,5]')
  })

  it('rejects headerless input', () => {
    expect(() => normalizeSessionSnapshot('{"type":"turn/start"}\n', ctx))
      .toThrow('session snapshot must start with a session header')
  })
})

describe('tokenizeSessionFixtureCwd', () => {
  it.each([
    {
      name: 'macOS',
      context: {
        sessionIds: [],
        cwd: '/var/folders/2g/snapshot/T/acp-snap-cwd-abc123',
        cwdAliases: ['/private/var/folders/2g/snapshot/T/acp-snap-cwd-abc123'],
      },
      reportedCwd: '/private/var/folders/2g/snapshot/T/acp-snap-cwd-abc123',
    },
    {
      name: 'Linux',
      context: {
        sessionIds: [],
        cwd: '/tmp/acp-snap-cwd-abc123',
      },
      reportedCwd: '/tmp/acp-snap-cwd-abc123',
    },
    {
      name: 'Windows',
      context: {
        sessionIds: [],
        cwd: String.raw`C:\Users\runner\AppData\Local\Temp\acp-snap-cwd-abc123`,
      },
      reportedCwd: String.raw`C:\Users\runner\AppData\Local\Temp\acp-snap-cwd-abc123`,
    },
  ])('stores $name temporary workspaces with one portable root token', ({ context, reportedCwd }) => {
    const raw = [
      JSON.stringify({ type: 'session', id: 's', createdAt: 1, cwd: context.cwd }),
      JSON.stringify({
        type: 'tool/result',
        seq: 1,
        time: 2,
        data: {
          content: [{
            type: 'text',
            text: `wrote ${reportedCwd}/proof.txt. alias /different/root/acp-snap-cwd-abc123/alias.txt. cwd ${context.cwd}. Next; kept ${context.cwd}-backup, ${context.cwd}.backup, and /tmp/authored.txt`,
          }],
        },
      }),
      '',
    ].join('\n')

    const out = tokenizeSessionFixtureCwd(raw)
    const result = JSON.parse(out.split('\n')[1] as string) as {
      data: { content: { text: string }[] }
    }
    const resultText = (result.data.content[0] as { text: string }).text

    expect(out).toContain('"cwd":"{{cwd}}"')
    expect(resultText).toContain('wrote {{cwd}}/proof.txt')
    expect(resultText).toContain('alias {{cwd}}/alias.txt')
    expect(resultText).toContain('cwd {{cwd}}. Next')
    expect(resultText).toContain(`${context.cwd}-backup`)
    expect(resultText).toContain(`${context.cwd}.backup`)
    expect(resultText).toContain('/tmp/authored.txt')
    expect(resultText).not.toContain(`${reportedCwd}/proof.txt`)
    expect(tokenizeSessionFixtureCwd(out)).toBe(out)
  })

  it('collapses a residual macOS realpath prefix around an existing cwd token', () => {
    const raw = [
      JSON.stringify({ type: 'session', id: 's', createdAt: 1, cwd: '{{cwd}}' }),
      JSON.stringify({
        type: 'tool/result',
        seq: 1,
        time: 2,
        data: { content: [{ type: 'text', text: 'wrote /private{{cwd}}/proof.txt' }] },
      }),
      '',
    ].join('\n')

    const out = tokenizeSessionFixtureCwd(raw)
    expect(out).toContain('wrote {{cwd}}/proof.txt')
    expect(out).not.toContain('/private{{cwd}}')
    expect(tokenizeSessionFixtureCwd(out)).toBe(out)
  })

  it('preserves an independent Session directory relative to the scenario workspace', () => {
    const workspace = '/tmp/snapshot-sessions-abc123'
    const raw = [
      JSON.stringify({ type: 'session', id: 'recipient', cwd: `${workspace}/recipient` }),
      JSON.stringify({ type: 'user/message', data: { content: [{
        type: 'text', text: `Recipient directory: ${workspace}/recipient; sender directory: ${workspace}`,
      }] } }),
      '',
    ].join('\n')
    const output = tokenizeSessionFixtureCwd(raw, workspace)
    expect(output).toContain('"cwd":"{{cwd}}/recipient"')
    expect(output).toContain('Recipient directory: {{cwd}}/recipient; sender directory: {{cwd}}')
    expect(tokenizeSessionFixtureCwd(output, '{{cwd}}')).toBe(output)
  })

  it('rejects a log without a session cwd', () => {
    expect(() => tokenizeSessionFixtureCwd('')).toThrow(
      'acp-snapshot: cannot tokenize a cwd without a basename',
    )
  })
})

describe('extractSnapshotSpillPaths', () => {
  it.each([
    ['/tmp', '/'],
    ['/tmp', String.fromCharCode(92)],
    ['C:/t', String.fromCharCode(92)],
  ])('recognizes %s locators with %s separators in nested JSON omissions without scrubbing byte counts', (root, separator) => {
    const locator = `${root}/dsh-acp-snap-123456789/session-123456abcdef/abcdef123456-session-reference-1.txt`.replaceAll('/', separator)
    const notice = { sessionId: 'source', omittedBytes: 42, fullSnapshot: { status: 'saved', locator, bytes: 1234 } }
    const log = JSON.stringify({ type: 'user/message', data: { content: [{ type: 'text', text: JSON.stringify([notice]) }] } })
    const encodedLocator = JSON.stringify(JSON.stringify(locator).slice(1, -1)).slice(1, -1)
    expect(extractSnapshotSpillPaths(log)).toEqual(new Map([['session-reference-1.txt', encodedLocator]]))
    const normalized = normalizeSessionLog(log, ctx)
    const unrelated = '/tmp/unrelated/session-123456abcdef/abcdef123456-session-reference-1.txt'
    expect(normalizeSessionLog(log.replaceAll(encodedLocator, unrelated), ctx)).toContain(unrelated)
    const expectedNotice = { ...notice, fullSnapshot: { ...notice.fullSnapshot, locator: '{{spillLocator:session-reference-1.txt}}' } }
    expect(normalized).toBe(JSON.stringify({ type: 'user/message', data: { content: [{ type: 'text', text: JSON.stringify([expectedNotice]) }] } }) + '\n')
    expect(normalized).toContain('{{spillLocator:session-reference-1.txt}}')
    expect(normalized).toContain('omittedBytes\\":42')
    expect(normalized).toContain('bytes\\":1234')
  })

  it.each(['canonical', 'native'] as const)('normalizes nested Windows local spill locators with %s paths', (cwdPathMode) => {
    const locator = String.raw`{{cwd}}\.spill\session-123456abcdef\abcdef123456-session-reference-1.txt`
    const notice = { locator, unrelated: String.raw`C:\work\literal\file.txt`, regex: String.raw`\d+\w` }
    const log = JSON.stringify({ type: 'user/message', data: { text: JSON.stringify(notice) } })
    const expected = { ...notice, locator: '{{spillLocator:session-reference-1.txt}}' }
    expect(normalizeSessionLog(log, ctx, { cwdPathMode })).toBe(
      JSON.stringify({ type: 'user/message', data: { text: JSON.stringify(expected) } }) + '\n',
    )
  })

  it('maps each spill filename to its full matched path, last match wins per name', () => {
    const log = [
      'Full formatted result stored at: /tmp/dsh-acp-snapshot-spill/session-c22bc3f1d2af/8a7b6c5d4e3f-bash.txt. Use read with offset/limit, or grep this path to search within it.',
      'stale copy at /tmp/dsh-acp-snap-012345678/session-aaaaaaaaaaaa/bbbbbbbbbbbb-grep.txt then',
      'fresh copy at /tmp/dsh-acp-snap-012345678/session-cccccccccccc/dddddddddddd-grep.txt then',
    ].join('\n')
    expect(extractSnapshotSpillPaths(log)).toEqual(new Map([
      ['bash.txt', '/tmp/dsh-acp-snapshot-spill/session-c22bc3f1d2af/8a7b6c5d4e3f-bash.txt'],
      ['grep.txt', '/tmp/dsh-acp-snap-012345678/session-cccccccccccc/dddddddddddd-grep.txt'],
    ]))
  })

  it('returns an empty map when the log carries no snapshot spill paths', () => {
    expect(extractSnapshotSpillPaths('no spill paths here, only /tmp/other.txt\n')).toEqual(new Map())
  })
})

/** One `system/message` record whose single text block carries the rendered prompt. */
function systemMessageEvent(text: string, seq = 2): string {
  return JSON.stringify({
    type: 'system/message',
    seq,
    time: 9,
    data: {
      turn: 1,
      step: 1,
      message: {
        id: '11111111-1111-4111-8111-111111111111',
        role: 'system',
        content: text.length === 0 ? [] : [{ type: 'text', text }],
        source: { kind: 'plugin', plugin: '@deepseek-ai/dsh-system-prompt' },
      },
    },
  })
}

describe('scrubModelRequestBulk', () => {
  const headerLine = JSON.stringify({ type: 'session', version: 0, id: 's', createdAt: 1, cwd: '/w' })
  const headerEvent = (header: object) =>
    JSON.stringify({ type: 'request/header', seq: 3, time: 9, data: { header, reason: 'initial' } })

  it('replaces system/message text and header tools with tokens, keeping config and reason', () => {
    const ev = headerEvent({
      config: { model: 'm' },
      tools: [{ name: 'read', description: 'Read a file.', parameters: { type: 'object' } }],
    })
    const out = scrubModelRequestBulk(`${headerLine}\n${systemMessageEvent('You are an agent.\nBe brief.')}\n${ev}\n`)
    expect(out).toContain('"content":[{"type":"text","text":"{{system}}"}]')
    expect(out).toContain('"tools":"{{tools}}"')
    expect(out).toContain('"config":{"model":"m"}')
    expect(out).toContain('"reason":"initial"')
    expect(out).not.toContain('You are an agent')
    expect(out).not.toContain('Read a file')
  })

  it('keeps an absent tools field absent and an empty system prompt empty (presence is behavior)', () => {
    const out = scrubModelRequestBulk(`${headerLine}\n${systemMessageEvent('')}\n${headerEvent({ config: { model: 'm' } })}\n`)
    expect(out).not.toContain('{{system}}')
    expect(out).toContain('"content":[]')
    expect(out).not.toContain('{{tools}}')
  })

  it('leaves malformed records with no scrubbable payload byte-identical', () => {
    const headerless = JSON.stringify({ type: 'request/header', seq: 10, time: 9, data: { reason: 'initial' } })
    const nullData = JSON.stringify({ type: 'request/header', seq: 11, time: 9, data: null })
    const messageless = JSON.stringify({ type: 'system/message', seq: 12, time: 9, data: { turn: 1, step: 1 } })
    const textless = JSON.stringify({
      type: 'system/message', seq: 13, time: 9, data: { message: { content: [{ type: 'image', data: 'x' }] } },
    })
    const raw = `${headerLine}\n${headerless}\n${nullData}\n${messageless}\n${textless}\n`
    expect(scrubModelRequestBulk(raw)).toBe(raw)
  })

  it('passes every other line through byte-for-byte and is idempotent', () => {
    const other = JSON.stringify({ type: 'assistant/chunk', seq: 4, time: 9, data: { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: 'hi' } } })
    const raw = `${headerLine}\n${systemMessageEvent('s')}\n${headerEvent({ config: { model: 'm' }, tools: [] })}\n${other}\n`
    const once = scrubModelRequestBulk(raw)
    expect(once.split('\n')[0]).toBe(headerLine)
    expect(once.split('\n')[3]).toBe(other)
    expect(scrubModelRequestBulk(once)).toBe(once)
  })
})

describe('scrubSessionSnapshot', () => {
  it('writes expanded source-event references and remains idempotent', () => {
    const input = [
      { type: 'session', id: 's' },
      { type: 'assistant/message', sourceEventSeqs: [[1, 3], 5], surfaceOp: 'append', data: { turn: 1, step: 1 } },
    ].map(record => JSON.stringify(record)).join('\n')

    const output = scrubSessionSnapshot(input)
    expect(output).toContain('"sourceEventSeqs":[1,2,3,5]')
    expect(scrubSessionSnapshot(output)).toBe(output)
  })

  it('writes stable feedback clocks while retaining notes and version identity', () => {
    const input = [
      { type: 'session', id: 's' },
      { type: 'feedback/message-put', data: { item: { version: 'opaque-version', createdAt: 12, updatedAt: 34, note: 'keep 12' } } },
      { type: 'feedback/message-put', data: null },
      { type: 'feedback/message-put', data: { item: null } },
      { type: 'feedback/message-put', data: { item: {} } },
    ].map(record => JSON.stringify(record)).join('\n')
    const output = scrubSessionSnapshot(input)
    expect(output).toContain('"version":"opaque-version","createdAt":0,"updatedAt":0,"note":"keep 12"')
    expect(scrubSessionSnapshot(output)).toBe(output)
  })

  it('normalizes Timeline task clocks and receipts without changing descriptions', () => {
    const records = [
      { type: 'session', id: 's' },
      { type: 'plugin:timeline/tree', data: { tree: {
        createdAt: 12, lastTaskUpdate: 15, tasks: [{ title: 'Keep 12', createdAt: 12, updatedAt: 15 }],
      }, receipt: { at: 15, previousAt: null } } },
      { type: 'plugin:timeline/tree', data: {} },
      { type: 'tool/result', data: { meta: { timeline: { at: 15, previousAt: 12 }, createdAt: 12 } } },
    ]
    const input = records.map(record => JSON.stringify(record)).join('\n')
    const output = scrubSessionSnapshot(input)
    expect(output).toContain('"createdAt":0,"lastTaskUpdate":0,"tasks":[{"title":"Keep 12","createdAt":0,"updatedAt":0}]')
    expect(output).toContain('"receipt":{"at":0,"previousAt":null}')
    expect(output).toContain('"timeline":{"at":0,"previousAt":0},"createdAt":12')
    expect(scrubSessionSnapshot(output)).toBe(output)
  })

  it('preserves the header while projecting and scrubbing each body record', () => {
    const header = '  {"type":"session","version":0,"id":"s","createdAt":7}  '
    const system = systemMessageEvent('secret', 0)
    const request = JSON.stringify({
      type: 'request/header', seq: 1, time: 9,
      data: { header: { tools: [{ name: 'read' }] }, reason: 'initial' },
    })
    const event = JSON.stringify({
      type: 'turn/start', seq: 2, time: 10,
      data: { turn: 1, seq: 41, time: 42 },
    })

    expect(scrubSessionSnapshot(`${header}\n${system}\n${request}\n${event}\n`)).toBe([
      header,
      '{"type":"system/message","data":{"turn":1,"step":1,"message":{"id":"11111111-1111-4111-8111-111111111111","role":"system","content":[{"type":"text","text":"{{system}}"}],"source":{"kind":"plugin","plugin":"@deepseek-ai/dsh-system-prompt"}}}}',
      '{"type":"request/header","data":{"header":{"tools":"{{tools}}"},"reason":"initial"}}',
      '{"type":"turn/start","data":{"turn":1,"seq":41,"time":42}}',
      '',
    ].join('\n'))
  })

  it('rejects headerless input', () => {
    expect(() => scrubSessionSnapshot('{"type":"turn/start"}\n'))
      .toThrow('session snapshot must start with a session header')
  })
})

describe('scrubSystemPrompts', () => {
  it('scrubs source and notice text while retaining separators and attribution', () => {
    const source = { kind: 'system-prompt', sections: [
      { name: 'workspace', order: 0, state: 'active', contentIndex: 1, noticeIndex: [0] },
      { name: 'plugin', order: 1, state: 'retired', noticeIndex: [3] },
    ] }
    const record = { type: 'system/message', data: { message: {
      content: [
        { type: 'text', text: 'Replacement notice.\n\n' },
        { type: 'text', text: 'Workspace /volatile/path' },
        { type: 'text', text: '\n\n' },
        { type: 'text', text: 'Plugin retired.' },
      ], source,
    } } }
    const normalized = scrubSystemPrompts(JSON.stringify(record))
    expect(JSON.parse(normalized)).toEqual({ type: 'system/message', data: { message: {
      content: [
        { type: 'text', text: '{{system}}\n\n' },
        { type: 'text', text: '{{system}}' },
        { type: 'text', text: '\n\n' },
        { type: 'text', text: '{{system}}' },
      ], source,
    } } })
    expect(scrubSystemPrompts(normalized)).toBe(normalized)
  })

  it('scrubs only system/message text while keeping header tools verbatim', () => {
    const header = JSON.stringify({
      type: 'request/header', seq: 1, time: 2,
      data: { header: { tools: [{ name: 'read', description: 'full schema' }] }, reason: 'initial' },
    })
    const replaced = JSON.stringify({
      type: 'system/message', seq: 3, time: 4,
      surfaceOp: { op: 'replace', start: 0, end: 0 },
      sourceEventSeqs: [0],
      data: { turn: 1, step: 2, message: { role: 'system', content: [{ type: 'text', text: 'new prompt' }] } },
    })

    const out = scrubSystemPrompts(`${systemMessageEvent('full prompt', 0)}\n${header}\n${replaced}\n`)
    expect(out.match(/"text":"{{system}}"/g)).toHaveLength(2)
    expect(out).not.toContain('full prompt')
    expect(out).not.toContain('new prompt')
    expect(out).toContain('"surfaceOp":{"op":"replace","start":0,"end":0}')
    expect(out.split('\n')[1]).toBe(header)
    expect(scrubSystemPrompts(out)).toBe(out)
  })
})

describe('scrubToolSchemas', () => {
  it('retains historical tool names when developer messages reference declarations', () => {
    const header = JSON.stringify({ type: 'request/header', data: { header: { tools: [
      { name: 'search', description: 'Full schema', parameters: {} },
      { name: 'fetch', description: 'Fetch schema', parameters: {} },
    ] } } })
    const update = JSON.stringify({ type: 'developer/message', data: {
      headerSeq: 0, message: { content: [{ type: 'tool-addition', toolName: 'fetch' }] },
    } })
    const out = scrubToolSchemas(`${header}\n${update}\n`)
    expect(JSON.parse(out.split('\n')[0]!)).toEqual({
      type: 'request/header', data: { header: { tools: ['search', 'fetch'] } },
    })
    expect(out.split('\n')[1]).toBe(update)
    expect(out).not.toContain('Full schema')
    expect(scrubToolSchemas(out)).toBe(out)
  })

  it('scrubs only tool-schema payloads while keeping prompts verbatim', () => {
    const header = JSON.stringify({
      type: 'request/header', seq: 1, time: 2,
      data: {
        header: { tools: [{ name: 'read', description: 'full schema', parameters: { type: 'object' } }] },
        reason: 'initial',
      },
    })
    const changed = JSON.stringify({
      type: 'request/header', seq: 2, time: 3,
      data: { header: { tools: [{ name: 'grep', description: 'new schema' }] }, reason: 'change' },
    })
    const toolless = JSON.stringify({
      type: 'request/header', seq: 3, time: 4,
      data: { header: { config: { model: 'm' } }, reason: 'resume' },
    })

    const out = scrubToolSchemas(`${systemMessageEvent('full prompt', 0)}\n${header}\n${changed}\n${toolless}\n`)
    expect(out.match(/"tools":"{{tools}}"/g)).toHaveLength(2)
    expect(out).not.toContain('full schema')
    expect(out).not.toContain('new schema')
    expect(out).toContain('full prompt')
    expect(out.split('\n')[3]).toBe(toolless)
    expect(scrubToolSchemas(out)).toBe(out)
  })
})
