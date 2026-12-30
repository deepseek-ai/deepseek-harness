import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
// @vitest-environment jsdom
import { contextMenuHook } from '@deepseek-ai/dsh-client-test-runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDisclosure } from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/use-disclosure.ts'
import { cleanup, fireEvent, render } from '@testing-library/react'

import type { StartedToolCall, ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { localizeAutoReviewDenial, normalizeAutoReviewReason, normalizeStoppedReason } from '../src/client/tool/models/auto-review-denial.ts'
import {
  classifyTool, formatToolBody, resultText, toolRowModel,
} from '../src/client/tool/models/tool-call-model.ts'
import { ToolRow } from '../src/client/tool/components/ToolRow.tsx'
import { GenericToolCard, type GenericToolCardProps } from '../src/client/tool/toolviews/GenericToolCard.tsx'
import { en, zh } from '@deepseek-ai/dsh-client-ui-conversation/src/client/locales.ts'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { brandString } from '@deepseek-ai/dsh-brand'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const t: GenericToolCardProps['t'] = makeTranslate(zh, commonZh)

const running = (over?: Partial<StartedToolCall>): StartedToolCall => {
  const argsRaw = over?.argsRaw ?? '{"command":"ls -la","description":"List files"}'
  return {
    phase: 'start' as const, args: PartialArguments.fromText(argsRaw), callId: 'c1', name: 'bash', argsRaw,
    turn: 1, step: 1, time: 1_000, subCalls: [], ...over,
  }
}

const result = (over?: Partial<ToolResultNode>): ToolResultNode => {
  const call = over?.call === undefined ? { name: 'bash', argsRaw: '{"command":"ls -la","description":"List files"}' } : over.call
  return {
    kind: 'tool-result', seq: 10, time: 2_000, callId: 'c1',
    name: call?.name ?? '', args: call === null ? PartialArguments.EMPTY : PartialArguments.fromText(call.argsRaw),
    call,
    callTime: 1_000,
    content: [], isError: false, subCalls: [], ...over,
  }
}

describe('tool-call-model', () => {
  it('classifies known tools and falls back to others', () => {
    expect(classifyTool('bash')).toBe('bash')
    expect(classifyTool('pwsh')).toBe('bash')
    expect(classifyTool('read')).toBe('read')
    expect(classifyTool('web_fetch')).toBe('read')
    expect(classifyTool('web_search')).toBe('search')
    expect(classifyTool('grep')).toBe('search')
    expect(classifyTool('write')).toBe('write')
    expect(classifyTool('edit')).toBe('edit')
    expect(classifyTool('run_code')).toBe('code')
    expect(classifyTool('cua_run_code')).toBe('code')
    expect(classifyTool('cua_run_code_extra')).toBe('others')
    expect(classifyTool('cordis_runtime_inspect')).toBe('read')
    // The v3 run-control verbs: `others` is the decided intent, not an
    // unclassified default (there is no program to show and no file to open).
    expect(classifyTool('cordis_run')).toBe('others')
    expect(classifyTool('cordis_stop')).toBe('others')
    expect(classifyTool('cordis_undefine')).toBe('others')
    expect(classifyTool('todo_write')).toBe('others')
  })

  it('names each cordis verb instead of leaving it a bare tool call', () => {
    // Every define/run pair the model makes puts a row in the flow, so the
    // generic "Tool call · cordis_run · dyn-1" fallback is user-visible slop.
    const titleOf = (name: string) => toolRowModel(name, running({ name, argsRaw: '{"id":"dyn-1"}' }))
    expect(t(titleOf('cordis_run').titleKey)).toBe('运行 Cordis 插件')
    expect(t(titleOf('cordis_stop').titleKey)).toBe('停止 Cordis 插件')
    expect(t(titleOf('cordis_undefine').titleKey)).toBe('移除 Cordis 插件')
    // An owned title takes the tool name out of the summary slot, leaving the
    // package id as the only mutable text.
    expect(titleOf('cordis_run').summary).toBe('dyn-1')
  })

  it('leaves cordis_define to its own keyed toolview', () => {
    // ui-cordis registers a keyed `tool.call.toolview` entry for cordis_define,
    // and a keyed hit replaces the generic row (this model is only reached
    // through the dispatch fallback). A mapping here would be unreachable, and a
    // title here would be a second answer to what the card already renders.
    const model = toolRowModel('cordis_define', running({ name: 'cordis_define', argsRaw: '{"name":"clock"}' }))
    expect(model.variant).toBe('others')
    expect(t(model.titleKey)).toBe('工具调用')
  })

  it('renders cordis mount verbs no shipped tool implements as generic calls', () => {
    // No shipped tool implements these cordis mount verbs, so a mapping would
    // be unreachable.
    expect(classifyTool('cordis_mount')).toBe('others')
    expect(t(toolRowModel('cordis_mount', running({ name: 'cordis_mount', argsRaw: '{}' })).titleKey)).toBe('工具调用')
    expect(t(toolRowModel('cordis_unmount', running({ name: 'cordis_unmount', argsRaw: '{}' })).titleKey)).toBe('工具调用')
  })

  it('gives the pwsh shell row the bash family treatment and localized command title', () => {
    const m = toolRowModel('pwsh', running())
    expect(m.variant).toBe('bash')
    expect(t(m.titleKey)).toBe('运行命令')
  })

  it('derives state across running/ok/error/interrupted', () => {
    expect(toolRowModel('bash', running()).state).toBe('running')
    expect(toolRowModel('bash', result()).state).toBe('ok')
    expect(toolRowModel('bash', result({ isError: true })).state).toBe('error')
    expect(toolRowModel('bash', result({ isError: true, error: { name: 'E', code: 'interrupted' } })).state).toBe('stopped')
  })

  it('derives the bash summary from description over command', () => {
    const m = toolRowModel('bash', running())
    expect(t(m.titleKey)).toBe('运行命令')
    expect(m.summary).toBe('List files')
    expect(toolRowModel('bash', running({ argsRaw: '{"command":"pwd"}' })).summary).toBe('pwd')
  })

  it.each([
    { name: 'web_search', variant: 'search', prefix: '' },
    { name: 'custom-tool', variant: 'others', prefix: 'custom-tool · ' },
  ])('prefers description for $variant summaries and retains the raw-argument fallback', ({ name, variant, prefix }) => {
    for (const withDescription of [true, false]) {
      const argsRaw = JSON.stringify({
        query: 'First argument',
        ...withDescription ? { description: 'Preferred description\nSecond line' } : {},
      })
      for (const block of [running({ name, argsRaw }), result({ call: { name, argsRaw } })]) {
        expect(toolRowModel(name, block)).toMatchObject({
          variant, summary: prefix + (withDescription ? 'Preferred description' : 'First argument'),
        })
      }
    }
  })

  it('keeps summaries single-line and falls back for opaque args', () => {
    expect(toolRowModel('bash', running({ argsRaw: '{"command":"a\\nb"}' })).summary).toBe('a')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/tmp/x.ts"}' })).summary).toBe('/tmp/x.ts')
    expect(toolRowModel('write', running({ name: 'write', argsRaw: '{"file_path":"src/x.ts"}' })).summary).toBe('src/x.ts')
    expect(toolRowModel('edit', running({ name: 'edit', argsRaw: '{"file_path":"src/x.ts"}' })).summary).toBe('src/x.ts')
    // Other rows prefix the real tool name into the summary slot (figma
    // flows: static "Tool call" title, the name rides the mutable summary).
    expect(toolRowModel('x', running({ argsRaw: '{"n":1}' })).summary).toBe('x · {"n":1}')
    expect(toolRowModel('x', running({ argsRaw: 'not json' })).summary).toBe('x · not json')
    expect(toolRowModel('x', running({ argsRaw: '' })).summary).toBe('x · c1')
    expect(toolRowModel('', running({ argsRaw: '' })).summary).toBe('c1')
  })

  it('joins multi-query web search arguments in the summary', () => {
    expect(toolRowModel('web_search', running({
      name: 'web_search',
      argsRaw: '{"queries":["first query","second\\nquery"]}',
    })).summary).toBe('first query, second')
  })

  it('names a web search by an image address by its host, and leaves an image of the conversation to the search row', () => {
    const summary = (source: string) =>
      toolRowModel('web_search', running({ name: 'web_search', argsRaw: JSON.stringify({ image: { source } }) })).summary
    expect(summary('https://img.example.com/a/b.png')).toBe('img.example.com')
    expect(summary(' https://img.example.com/a/b.png ')).toBe('img.example.com')
    expect(summary('https://')).toBe('https://')
    const digest = 'ab'.repeat(32)
    // The call names such an image by a content id or a read-only path; neither is shown.
    for (const source of [`sha256:${digest}`, digest, `/store/objects/ab/${digest}`, '/store/objects/b9/b970cd']) expect(summary(source)).toBe('')
  })

  it('exposes filePath for path/file_path args and skips URL-only reads', () => {
    expect(toolRowModel('read', result({ call: { name: 'read', argsRaw: '{"path":"src/a.ts"}' } })).filePath).toBe('src/a.ts')
    expect(toolRowModel('write', result({ call: { name: 'write', argsRaw: '{"file_path":"src/a.ts"}' } })).filePath).toBe('src/a.ts')
    expect(toolRowModel('edit', result({ call: { name: 'edit', argsRaw: '{"file_path":"src/a.ts"}' } })).filePath).toBe('src/a.ts')
    expect(toolRowModel('web_fetch', running({ name: 'web_fetch', argsRaw: '{"url":"https://example.com"}' })).filePath)
      .toBeUndefined()
    expect(toolRowModel('bash', running()).filePath).toBeUndefined()
  })

  it('displays workspace-rooted paths relative to the session cwd', () => {
    const cwd = '/Users/u/ws/'
    expect(toolRowModel('edit', running({ name: 'edit', argsRaw: '{"file_path":"/Users/u/ws/src/x.ts"}' }), cwd).summary).toBe('src/x.ts')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u/ws/a.md"}' }), cwd).summary).toBe('a.md')
    // Paths outside the workspace (and non-path summaries) stay verbatim.
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/etc/hosts"}' }), cwd).summary).toBe('/etc/hosts')
    expect(toolRowModel('bash', running({ argsRaw: '{"command":"pwd"}' }), cwd).summary).toBe('pwd')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u/ws/a.md"}' }), '').summary).toBe('/Users/u/ws/a.md')
  })

  it.each(['read', 'write', 'edit', 'read_image'].flatMap(name => [false, true].map(nested => ({ name, nested }))))('opens $name nested=$nested at its recorded target after later directory changes without relabeling it', ({ name, nested }) => {
    const block = result({ ...(nested ? { parentCallId: 'outer' } : {}), call: { name, argsRaw: '{"file_path":"note.txt"}' }, meta: { path: '/workspace/b/note.txt' } })
    for (const cwd of ['/workspace/a', '/workspace/c']) {
      const model = toolRowModel(name, block, cwd)
      expect(model.filePath).toBe('/workspace/b/note.txt')
      expect(model.summary).toBe('note.txt')
      const openFile = vi.fn()
      const view = render(<GenericToolCard
        getFileTriggerProps={() => ({})} useDisclosure={useDisclosure} phase="result" callId="c1" toolName={name} block={block} cwd={cwd} openFile={openFile} loadImage={vi.fn(async () => '')} t={t} />)
      fireEvent.click(view.getByText('note.txt'))
      expect(openFile).toHaveBeenCalledWith('/workspace/b/note.txt')
      view.unmount()
    }
  })

  it('keeps old root results usable and waits for recorded targets before opening relative pending or nested calls', () => {
    const call = { name: 'read', argsRaw: '{"file_path":"note.txt"}' }
    for (const meta of [undefined, null, [], { path: 7 }, { path: 'relative.txt' }]) {
      expect(toolRowModel('read', result({ call, meta }), '/original').filePath).toBe('note.txt')
    }
    expect(toolRowModel('read', running(call), '/original').filePath).toBeUndefined()
    expect(toolRowModel('read', result({ call, parentCallId: 'outer' }), '/original').filePath).toBeUndefined()
    expect(toolRowModel('read', result({ call, isError: true }), '/original').filePath).toBeUndefined()
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"file_path":"/absolute/note.txt"}' })).filePath).toBe('/absolute/note.txt')
  })

  it('abbreviates leftover POSIX home paths after cwd relativization', () => {
    const home = '/Users/u'
    const cwd = '/tmp/ws'
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u"}' }), cwd, home).summary).toBe('~')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u/notes.md"}' }), cwd, home).summary)
      .toBe('~/notes.md')
    // Workspace-relative wins: a home-and-cwd descendant stays short, not `~/…`.
    expect(toolRowModel(
      'read',
      running({ name: 'read', argsRaw: '{"path":"/Users/u/proj/src/a.ts"}' }),
      '/Users/u/proj',
      home,
    ).summary).toBe('src/a.ts')
    // Prefix boundary: `/Users/u2` is not under `/Users/u`.
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u2/a.ts"}' }), cwd, home).summary)
      .toBe('/Users/u2/a.ts')
    expect(toolRowModel(
      'read',
      running({ name: 'read', argsRaw: '{"path":"C:\\\\Users\\\\u\\\\a.ts"}' }),
      cwd,
      home,
    ).summary).toBe('C:\\Users\\u\\a.ts')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u/a.ts"}' }), cwd).summary)
      .toBe('/Users/u/a.ts')
  })

  it('body pretty-prints JSON args, keeps raw non-JSON, null when empty', () => {
    expect(formatToolBody('bash', toolRowModel('bash', running({ argsRaw: '{"a":1}' })).bodyRaw ?? ''))
      .toBe('{\n  "a": 1\n}')
    expect(formatToolBody('bash', toolRowModel('bash', running({ argsRaw: 'raw' })).bodyRaw ?? ''))
      .toBe('raw')
    expect(toolRowModel('bash', running({ argsRaw: '' })).bodyRaw).toBeNull()
    expect(toolRowModel('bash', result({ call: null })).bodyRaw).toBeNull()
  })

  it('a code row with an empty program falls back to the args JSON envelope', () => {
    const model = toolRowModel('run_code', running({ name: 'run_code', argsRaw: '{"code":""}' }))
    expect(formatToolBody(model.variant, model.bodyRaw ?? ''))
      .toBe('{\n  "code": ""\n}')
  })

  it('resultText retains text and image JSON and uses the structured failure when content is empty', () => {
    expect(resultText(result({ content: [{ type: 'text', text: 'a\nb' }] }))).toBe('a\nb')
    const image = { type: 'image' as const, attachment: { attachmentId: brandString<AttachmentId>('sha256:image'), mediaType: 'image/png' as const, width: 8, height: 4, bytes: 64 } }
    expect(resultText(result({ content: [image] }))).toBe(JSON.stringify(image, null, 2))
    const reasoning = { type: 'reasoning' as const, text: 'detail' }
    expect(resultText(result({ content: [reasoning] }))).toBe(JSON.stringify(reasoning, null, 2))
    expect(resultText(result({ content: [], isError: true, error: { name: 'ToolError', code: 'denied' } })))
      .toBe('ToolError: denied')
    expect(resultText(result({ content: [] }))).toBe('')
  })

  it('preserves image JSON when the formatter declines', () => {
    for (const content of ['[{"type":"image"}]', '[{"type":"image","attachment":null}]',
      '[{"type":"image","attachment":{"width":"8"}}]']) {
      const blocks = JSON.parse(content) as ToolResultNode['content']
      expect(resultText(result({ content: blocks }), () => undefined)).toBe(JSON.stringify(blocks[0], null, 2))
    }
  })

  it('separates image references without duplicating an emitted newline', () => {
    const attachment = { attachmentId: brandString<AttachmentId>('sha256:image'), mediaType: 'image/png' as const, width: 8, height: 4, bytes: 64 }
    for (const text of ['a', 'a\n']) {
      expect(resultText(result({ content: [{ type: 'text', text }, { type: 'image', attachment }] }), () => 'sha256:image'))
        .toBe('a\nsha256:image')
    }
    expect(resultText(result({ content: [{ type: 'text', text: 'a\n\n' }, { type: 'image', attachment }] }), () => 'sha256:image'))
      .toBe('a\n\nsha256:image')
  })

  it('derives output from the settled result and null while running or blank', () => {
    expect(toolRowModel('bash', result({ content: [{ type: 'text', text: 'out' }] })).output).toBe('out')
    expect(toolRowModel('bash', running()).output).toBeNull()
    expect(toolRowModel('bash', result({ content: [] })).output).toBeNull()
  })

  it.each([false, true])('shares formatted image output with its error summary, failure=%s', (isError) => {
    const image = { type: 'image' as const, attachment: { attachmentId: brandString<AttachmentId>('sha256:image'), mediaType: 'image/png' as const, width: 8, height: 4, bytes: 64 } }
    const formatImage = vi.fn(() => 'selected image')
    const model = toolRowModel('run_code', result({ content: [image], isError }), undefined, undefined, formatImage)
    expect(model.output).toBe('selected image')
    expect(model.errorSummary).toBe(isError ? 'selected image' : null)
    expect(formatImage).toHaveBeenCalledOnce()
  })

  it('derives errorSummary as the first output line on error rows only', () => {
    const failed = result({ content: [{ type: 'text', text: 'boom\ndetail' }], isError: true })
    expect(toolRowModel('bash', failed).errorSummary).toBe('boom')
    expect(toolRowModel('bash', result({ content: [{ type: 'text', text: 'boom' }] })).errorSummary).toBeNull()
    expect(toolRowModel('bash', result({ content: [], isError: true })).errorSummary).toBeNull()
    expect(toolRowModel('bash', running()).errorSummary).toBeNull()
  })

  it('derives Auto-review denial only from the exact structured error identity', () => {
    const denied = result({
      parentCallId: 'outer:code:1',
      isError: true,
      error: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: ' raw\nreason ' },
    })
    expect(toolRowModel('bash', denied).autoReviewDenial).toEqual({ kind: 'denied', reason: ' raw\nreason ' })
    expect(toolRowModel('bash', result({
      isError: true,
      error: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED' },
    })).autoReviewDenial).toEqual({ kind: 'denied', reason: null })
    expect(toolRowModel('bash', result({
      isError: true,
      error: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: 42 },
    } as never)).autoReviewDenial).toEqual({ kind: 'denied', reason: null })
    for (const [name, code, kind] of [
      ['AutoReviewStoppedError', 'AUTO_REVIEW_STOPPED', 'stopped'],
      ['AutoReviewUserRejectedError', 'AUTO_REVIEW_USER_REJECTED', 'user-rejected'],
      ['AutoReviewFailedError', 'AUTO_REVIEW_FAILED', 'failed'],
    ] as const) {
      expect(toolRowModel('bash', result({ isError: true, error: { name, code, reason: 'why' } })).autoReviewDenial)
        .toEqual({ kind, reason: 'why' })
    }
    expect(toolRowModel('bash', result({
      isError: true,
      error: { name: 'AutoReviewStoppedError', code: 'AUTO_REVIEW_DENIED' },
    })).autoReviewDenial).toBeNull()
    expect(toolRowModel('bash', result({
      isError: true,
      error: { name: 'AutoReviewDeniedError', code: 'OTHER' },
    })).autoReviewDenial).toBeNull()
    expect(toolRowModel('bash', result({
      isError: true,
      error: { name: 'OtherError', code: 'AUTO_REVIEW_DENIED' },
    })).autoReviewDenial).toBeNull()
    expect(toolRowModel('bash', result({
      isError: false,
      error: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED' },
    })).autoReviewDenial).toBeNull()
    expect(toolRowModel('bash', running()).autoReviewDenial).toBeNull()
  })

  it('normalizes Auto-review reasons only for localized display and falls back when blank', () => {
    expect(normalizeAutoReviewReason('  first\r\n\nsecond\u2028\u2029third  ')).toBe('first second third')
    expect(normalizeAutoReviewReason(' \r\n\u2028 ')).toBeNull()
    expect(normalizeAutoReviewReason(null)).toBeNull()
    expect(normalizeStoppedReason('Call 1: a\r\nmore\nCall 2: b\n')).toBe('a more; b')
    expect(normalizeStoppedReason('Call 2: r2\nCall 3: \nCall 5: r5')).toBe('r2; r5')
    expect(normalizeStoppedReason('Call 3: ')).toBeNull()
    expect(normalizeStoppedReason(null)).toBeNull()
    expect(localizeAutoReviewDenial({ kind: 'denied', reason: null }, t)).toEqual({
      output: '工具未执行。原因：自动模式未授权此次操作',
      state: 'error',
    })
    expect(localizeAutoReviewDenial({ kind: 'stopped', reason: 'Call 1: a\nCall 2: b' }, t)).toEqual({
      output: '自动模式允许了此调用，但拒绝了同一回复中的其他调用，因此工具未执行。a; b',
      state: 'stopped',
    })
    expect(localizeAutoReviewDenial({ kind: 'stopped', reason: null }, t).output)
      .toBe('自动模式允许了此调用，但拒绝了同一回复中的其他调用，因此工具未执行。')
    expect(localizeAutoReviewDenial({ kind: 'stopped', reason: 'Call 2: ' }, t).output)
      .toBe('自动模式允许了此调用，但拒绝了同一回复中的其他调用，因此工具未执行。')
    expect(localizeAutoReviewDenial({ kind: 'user-rejected', reason: 'rate limited' }, t)).toEqual({
      output: '自动授权无法运行，用户拒绝了此调用，因此工具未执行。原因：rate limited',
      state: 'error',
    })
    expect(localizeAutoReviewDenial({ kind: 'user-rejected', reason: null }, t).output).toContain('原因未知')
    expect(localizeAutoReviewDenial({ kind: 'failed', reason: 'rate limited' }, t)).toEqual({
      output: '自动授权无法检查此调用，因此工具未执行。原因：rate limited',
      state: 'error',
    })
    expect(localizeAutoReviewDenial({ kind: 'failed', reason: ' ' }, t).output).toContain('原因未知')
  })

  it('gives Cordis lifecycle tools action titles over their generic variants', () => {
    expect(toolRowModel('cordis_runtime_inspect', running({
      name: 'cordis_runtime_inspect',
      argsRaw: '{"what":"api","name":"tools"}',
    }))).toMatchObject({
      variant: 'read',
      titleKey: 'tool.title.inspect',
      summary: 'api',
    })
    expect(toolRowModel('cordis_run', running({
      name: 'cordis_run',
      argsRaw: '{"id":"dyn-2"}',
    }))).toMatchObject({
      variant: 'others',
      titleKey: 'tool.title.runCordis',
      summary: 'dyn-2',
    })
    expect(toolRowModel('cordis_undefine', result({
      call: { name: 'cordis_undefine', argsRaw: '{"id":"dyn-2"}' },
    }))).toMatchObject({
      variant: 'others',
      titleKey: 'tool.title.removeCordis',
      summary: 'dyn-2',
    })
  })
})

describe('ToolRow', () => {
  const rowProps = {
    useDisclosure,
    t,
    variant: 'bash' as const, icon: <i data-testid="tool-icon" />, title: 'Bash',
    summary: 'List files', bodyRaw: '{"a":1}', state: 'ok' as const,
  }

  it('declares file and URL menus without losing line numbers or toggling the row', () => {
    const open = vi.fn(), openFile = vi.fn()
    const view = render(<ToolRow fileContextMenuProps={contextMenuHook(open)().getTriggerProps({ kind: 'file', value: { sessionId: 'original' as SessionId, path: '/workspace/file.ts', line: 42 } })} {...rowProps} variant="read" summary="file.ts:42" filePath="/workspace/file.ts" filePathLine={42} onOpenFile={openFile} />)
    const file = view.getByRole('button', { name: 'file.ts:42' })
    file.getBoundingClientRect = () => new DOMRect(10, 20, 100, 20)
    fireEvent.contextMenu(file, { clientX: 30, clientY: 40 })
    fireEvent.keyDown(file, { key: 'F10', shiftKey: true })
    expect(open.mock.calls).toEqual([
      [{ kind: 'file', value: { sessionId: 'original', path: '/workspace/file.ts', line: 42 } }, { x: 30, y: 40 }],
      [{ kind: 'file', value: { sessionId: 'original', path: '/workspace/file.ts', line: 42 } }, { x: 10, y: 40 }],
    ])
    expect(view.container.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false')
    expect(openFile).not.toHaveBeenCalled()
    view.rerender(<ToolRow urlContextMenuProps={contextMenuHook(open)().getTriggerProps({ kind: 'url', value: { url: 'https://example.com?q=1#part' } })} {...rowProps} summary="Website" href="https://example.com?q=1#part" />)
    const link = view.getByRole('link')
    fireEvent.contextMenu(link, { clientX: 40, clientY: 50 })
    expect(open).toHaveBeenLastCalledWith({ kind: 'url', value: { url: 'https://example.com?q=1#part' } }, { x: 40, y: 50 })
    fireEvent.keyDown(link, { key: 'F10', shiftKey: true })
    expect(open).toHaveBeenLastCalledWith({ kind: 'url', value: { url: 'https://example.com?q=1#part' } }, { x: 0, y: 0 })
    expect(view.container.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false')
  })

  it('renders leading icon, title and summary while collapsed', () => {
    const view = render(<ToolRow {...rowProps} />)
    expect(view.queryByTestId('tool-icon')).not.toBeNull()
    expect(view.getByText('Bash')).toBeTruthy()
    expect(view.getByText('List files')).toBeTruthy()
    expect(view.container.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false')
  })

  it('row click expands: chevron leading, summary kept inline, body in the scrolling card', () => {
    const view = render(<ToolRow {...rowProps} />)
    fireEvent.click(view.getByRole('button'))
    expect(view.queryByTestId('tool-icon')).toBeNull()
    expect(view.container.querySelector('svg')).not.toBeNull()
    expect(view.getByText('List files')).toBeTruthy()
    expect(view.getByText(/"a": 1/)).toBeTruthy()
    expect(view.container.querySelector('[class*="ioCard"]')).not.toBeNull()
    fireEvent.click(view.getByRole('button'))
    expect(view.queryByTestId('tool-icon')).not.toBeNull()
    expect(view.getByText('List files')).toBeTruthy()
  })

  it('shows totals once and shared context once when an edit expands', () => {
    const view = render(<ToolRow {...rowProps} variant="edit" title="Edit" summary="settings.ts" diff={{
      card: { diffs: [{
        path: 'settings.ts',
        oldText: 'start\nsecond\nthird\nold\nfourth\nfifth\nend',
        newText: 'start\nsecond\nthird\nnew\nfourth\nfifth\nend',
      }] },
    }} />)
    expect(view.container.querySelector('[data-disclosure-row]')?.textContent).toContain('+1 -1')
    expect(view.container.querySelector('[data-diff]')).toBeNull()
    fireEvent.click(view.getByRole('button'))
    expect(view.getAllByText('+1')).toHaveLength(1)
    expect(view.getAllByText('-1')).toHaveLength(1)
    expect(view.getAllByText('start')).toHaveLength(1)
    expect(view.getAllByText('end')).toHaveLength(1)
    expect(view.getByText('old', { exact: true })).toBeTruthy()
    expect(view.getByText('new', { exact: true })).toBeTruthy()
    expect(view.queryByRole('button', { name: /展开其余/ })).toBeNull()
  })

  it('formats the argument body only while expanding it', () => {
    const stringify = vi.spyOn(JSON, 'stringify')
    const bodyFormatCalls = () => stringify.mock.calls.filter(
      ([value, replacer, space]) => typeof value === 'object'
        && value !== null
        && 'a' in value
        && (value as { a?: unknown }).a === 1
        && replacer === null
        && space === 2,
    ).length
    const view = render(<ToolRow {...rowProps} />)
    expect(bodyFormatCalls()).toBe(0)

    fireEvent.click(view.getByRole('button'))
    expect(bodyFormatCalls()).toBe(1)
    expect(view.getByText(/"a": 1/)).toBeTruthy()

    fireEvent.click(view.getByRole('button'))
    expect(bodyFormatCalls()).toBe(1)
    expect(view.queryByText(/"a": 1/)).toBeNull()
  })

  it('keeps the business icon across running and error states', () => {
    const runningView = render(<ToolRow {...rowProps} state="running" />)
    expect(runningView.queryByTestId('tool-icon')).not.toBeNull()
    expect(runningView.container.querySelector('[data-state="running"]')).not.toBeNull()
    const errorView = render(<ToolRow {...rowProps} state="error" />)
    expect(errorView.container.querySelector('[data-testid="tool-icon"]')).not.toBeNull()
    expect(errorView.container.querySelector('[class*="chevronHover"]')).not.toBeNull()
  })

  it('non-expandable rows render a passive leading slot and no row button', () => {
    const view = render(<ToolRow {...rowProps} bodyRaw={null} />)
    expect(view.queryByRole('button')).toBeNull()
    expect(view.container.querySelector('[aria-expanded]')).toBeNull()
    expect(view.queryByTestId('tool-icon')).not.toBeNull()
  })

  it('the row toggles from Enter and Space, ignoring other keys', () => {
    const view = render(<ToolRow {...rowProps} />)
    const row = view.getByRole('button')
    fireEvent.keyDown(row, { key: 'Tab' })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    fireEvent.keyDown(row, { key: 'Enter' })
    expect(row.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(row, { key: ' ' })
    expect(row.getAttribute('aria-expanded')).toBe('false')
  })

  it('file rows expand from the row while the path link opens without toggling', () => {
    const open = vi.fn()
    const view = render(
      <ToolRow {...rowProps} variant="read" title="Read" summary="src/a.ts" filePath="src/a.ts" onOpenFile={open} />,
    )
    const row = view.getByRole('button', { name: /Read/ })
    const path = view.getByText('src/a.ts')
    for (const key of ['Enter', ' ', 'Tab']) {
      fireEvent.keyDown(path, { key })
      expect(row.getAttribute('aria-expanded')).toBe('false')
    }
    // Path click opens the file and leaves the row collapsed.
    fireEvent.click(path)
    expect(open).toHaveBeenCalledWith('src/a.ts')
    expect(row.getAttribute('aria-expanded')).toBe('false')
    // Row click (outside the link) expands the args body.
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(view.getByText(/"a": 1/)).toBeTruthy()
  })

  it('a file path without onOpenFile renders a plain summary on an expandable row', () => {
    const view = render(
      <ToolRow {...rowProps} variant="write" title="Write" summary="作文.md" filePath="作文.md" />,
    )
    expect(view.container.querySelector('button')).toBeNull()
    const row = view.getByRole('button')
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(view.getByText(/"a": 1/)).toBeTruthy()
  })

  it('non-file rows do not open anything when the summary is clicked', () => {
    const open = vi.fn()
    const view = render(<ToolRow {...rowProps} onOpenFile={open} />)
    fireEvent.click(view.getByText('List files'))
    expect(open).not.toHaveBeenCalled()
  })

  it('an error row shows the failure first line in the collapsed summary and the full text expanded', () => {
    const view = render(
      <ToolRow {...rowProps} state="error" errorSummary="boom" output={'boom\ndetail'} />,
    )
    expect(view.getByText('boom')).toBeTruthy()
    expect(view.queryByText('List files')).toBeNull()
    fireEvent.click(view.getByRole('button'))
    expect(view.getByText(/detail/)).toBeTruthy()
    expect(view.container.querySelector('[data-error]')).not.toBeNull()
  })

  it('an error row without an error summary keeps the args summary', () => {
    const view = render(<ToolRow {...rowProps} state="error" errorSummary={null} />)
    const summary = view.getByText('List files')
    expect(summary.parentElement?.className).toContain('errorSummary')
  })

  it('renders summarySuffix outside the ellipsized summary span, and drops it on a failure line', () => {
    const view = render(<ToolRow {...rowProps} summarySuffix="+2" />)
    const summary = view.getByText('List files')
    const suffix = view.getByText('+2')
    // Separate spans: .summary truncates, the suffix must not travel inside it.
    expect(summary.contains(suffix)).toBe(false)
    view.unmount()
    // The failure line replaces the summary wholesale, so the suffix goes with it.
    const failed = render(
      <ToolRow {...rowProps} state="error" errorSummary="boom" summarySuffix="+2" />,
    )
    expect(failed.queryByText('+2')).toBeNull()
  })

  it('places the summary suffix before diff totals without replacing them', () => {
    const diff = { card: { diffs: [{ path: 'out.txt', oldText: null, newText: 'one\ntwo\n' }] } }
    const view = render(<ToolRow {...rowProps} variant="write" summary="out.txt" summarySuffix="2KB" diff={diff} />)
    expect(view.container.querySelector('[data-disclosure-row]')?.textContent).toMatch(/2KB.*\+2 -0/)
    for (const state of ['error', 'stopped'] as const) {
      view.rerender(<ToolRow {...rowProps} state={state} summarySuffix="2KB" diff={diff} />)
      expect(view.queryByText('2KB')).toBeNull()
      expect(view.queryByText('+2')).toBeNull()
      expect(view.queryByText('-0')).toBeNull()
    }
  })

  it('an error file row drops the open-file link (the summary is failure prose, not the path)', () => {
    const open = vi.fn()
    const view = render(
      <ToolRow
        {...rowProps}
        variant="write" title="Write" state="error" errorSummary="cannot overwrite"
        filePath="src/a.ts" onOpenFile={open}
      />,
    )
    fireEvent.click(view.getByText('cannot overwrite'))
    expect(open).not.toHaveBeenCalled()
    // The failure line renders as plain text, not the underlined link button.
    expect(view.container.querySelector('[class*="fileLink"]')).toBeNull()
  })

  it('the expanded body carries a hover Inspect pill that fires the callback', () => {
    const inspect = vi.fn()
    const view = render(<ToolRow {...rowProps} inspect={inspect} />)
    // Collapsed: no pill.
    expect(view.queryByText('查看')).toBeNull()
    fireEvent.click(view.getByRole('button', { name: /Bash/ }))
    const pill = view.getByText('查看')
    expect(pill.closest('[data-inspect-scope]')).not.toBeNull()
    fireEvent.click(pill)
    expect(inspect).toHaveBeenCalledTimes(1)
    // The pill click must not collapse the row (body is a .row sibling).
    expect(view.getByRole('button', { name: /Bash/ }).getAttribute('aria-expanded')).toBe('true')
  })

  it('no inspect callback, no pill', () => {
    const view = render(<ToolRow {...rowProps} />)
    fireEvent.click(view.getByRole('button'))
    expect(view.queryByText('查看')).toBeNull()
  })

  it('the expanded card gutter-labels each section it carries (IN / OUT)', () => {
    const both = render(<ToolRow {...rowProps} output="result text" />)
    fireEvent.click(both.getByRole('button'))
    expect(both.getByText('输入')).toBeTruthy()
    expect(both.getByText('输出')).toBeTruthy()
    expect(both.getByText('result text')).toBeTruthy()
    cleanup()
    const inputOnly = render(<ToolRow {...rowProps} />)
    fireEvent.click(inputOnly.getByRole('button'))
    expect(inputOnly.getByText('输入')).toBeTruthy()
    expect(inputOnly.queryByText('输出')).toBeNull()
    cleanup()
    const outputOnly = render(<ToolRow {...rowProps} bodyRaw={null} output="only out" />)
    fireEvent.click(outputOnly.getByRole('button'))
    expect(outputOnly.queryByText('输入')).toBeNull()
    expect(outputOnly.getByText('输出')).toBeTruthy()
    expect(outputOnly.getByText('only out')).toBeTruthy()
  })
})

describe('GenericToolCard', () => {
  const props = (toolName: string, block: StartedToolCall | ToolResultNode): GenericToolCardProps => ({
    getFileTriggerProps: () => ({}),
    loadImage: vi.fn(() => Promise.reject(new Error('not used'))),
    useDisclosure, callId: 'c1', toolName, ...('kind' in block ? { phase: 'result' as const, block: block } : { phase: block.phase, block: block }), openFile: vi.fn(), t,
  })

  it.each([
    [t, 'sha256:image (8x4px，64 字节)'],
    [makeTranslate(en), 'sha256:image (8x4px, 64 bytes)'],
  ] as const)('localizes compact image references in the generic card', (translate, expected) => {
    const attachment = { attachmentId: brandString<AttachmentId>('sha256:image'), mediaType: 'image/png' as const, width: 8, height: 4, bytes: 64 }
    const block = result({ content: [{ type: 'text', text: 'before\n' }, { type: 'image', attachment }] })
    const view = render(<GenericToolCard {...props('run_code', block)} t={translate} />)
    fireEvent.click(view.getByRole('button'))
    expect(view.container.textContent).toContain(expected)
    expect(view.container.querySelector('[class*="output"]')?.textContent ?? view.container.textContent).not.toContain('before\n\nsha256:')
  })

  it.each([
    '{"type":"image"}',
    '{"type":"image","attachment":null}',
    '{"type":"image","attachment":[]}',
    '{"type":"image","attachment":{"attachmentId":"image","width":"8","height":4,"bytes":64}}',
    '{"type":"image","attachment":{"attachmentId":"image","width":8,"height":4,"bytes":0}}',
    '{"type":"image","attachment":{"attachmentId":"image","name":12,"width":8,"height":4,"bytes":64}}',
    '{"type":"image","attachment":{"width":8,"height":4,"bytes":64}}',
  ])('renders malformed image references as JSON: %s', (json) => {
    const content = JSON.parse(`[${json}]`) as ToolResultNode['content']
    const view = render(<GenericToolCard {...props('run_code', result({ content }))} />)
    fireEvent.click(view.getByRole('button'))
    expect(view.container.textContent).toContain(JSON.stringify(content[0], null, 2))
  })

  it('renders the classified variant row from the frozen slice', () => {
    const view = render(<GenericToolCard {...props('bash', result())}
      getFileTriggerProps={() => ({})} />)
    expect(view.getByText('运行命令')).toBeTruthy()
    expect(view.getByText('List files')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="bash"]')).not.toBeNull()
  })

  it.each([
    'bash', 'read', 'grep', 'write', 'run_code', 'unknown_tool',
  ] as const)('keeps the %s business family artwork on failure', (toolName) => {
    const failed = result({
      call: { name: toolName, argsRaw: '{}' },
      content: [{ type: 'text', text: 'failed' }],
      isError: true,
    })
    const view = render(<GenericToolCard {...props(toolName, failed)}
      getFileTriggerProps={() => ({})} />)
    const root = view.container.querySelector(`[data-tool="${toolName}"]`)!
    expect(root.querySelector('[data-disclosure-row] > :first-child svg')).not.toBeNull()
    expect(root.querySelector('[data-state]')).toBeNull()
  })

  it('unknown tools land on the others variant titled Tool call', () => {
    const view = render(
      <GenericToolCard {...props('custom_tool', running({ name: 'custom_tool', argsRaw: '{"note":"x"}' }))}
        getFileTriggerProps={() => ({})} />,
    )
    expect(view.getByText('工具调用')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="others"]')).not.toBeNull()
    expect(view.container.querySelector('[data-state="running"]')).not.toBeNull()
  })

  it('renders edit with its dedicated title, icon variant, and path summary', () => {
    const view = render(
      <GenericToolCard {...props('edit', running({
        name: 'edit',
        argsRaw: '{"file_path":"src/x.ts","old_string":"before","new_string":"after"}',
      }))}
      getFileTriggerProps={() => ({})} />,
    )
    expect(view.getByText('编辑')).toBeTruthy()
    expect(view.getByText('src/x.ts')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="edit"]')).not.toBeNull()
    expect(view.container.querySelector('svg')).not.toBeNull()
  })

  it('renders write with its dedicated title, icon variant, and path summary', () => {
    const view = render(
      <GenericToolCard {...props('write', running({
        name: 'write',
        argsRaw: '{"file_path":"src/x.ts","content":"hello"}',
      }))}
      getFileTriggerProps={() => ({})} />,
    )
    expect(view.getByText('写入')).toBeTruthy()
    expect(view.getByText('src/x.ts')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="write"]')).not.toBeNull()
    expect(view.container.querySelector('svg')).not.toBeNull()
  })

  it('passes the owner inspect callback through to the expanded row pill', () => {
    const inspect = vi.fn()
    const view = render(<GenericToolCard {...props('bash', result())} inspect={inspect}
      getFileTriggerProps={() => ({})} />)
    fireEvent.click(view.getByRole('button', { name: /运行命令/ }))
    fireEvent.click(view.getByText('查看'))
    expect(inspect).toHaveBeenCalledTimes(1)
  })

  it('file-path summary click reaches openFile; bash summary does not', () => {
    const file = props('read', result({ call: { name: 'read', argsRaw: '{"path":"src/x.ts"}' } }))
    const fileView = render(<GenericToolCard {...file}
      getFileTriggerProps={() => ({})} />)
    fireEvent.click(fileView.getByText('src/x.ts'))
    expect(file.openFile).toHaveBeenCalledWith('src/x.ts')

    const bash = props('bash', result())
    const bashView = render(<GenericToolCard {...bash}
      getFileTriggerProps={() => ({})} />)
    fireEvent.click(bashView.getByText('List files'))
    expect(bash.openFile).not.toHaveBeenCalled()
  })

  it('renders a nested Auto denial as one localized OUT line without formatting its input', () => {
    const stringify = vi.spyOn(JSON, 'stringify')
    const denied = result({
      parentCallId: 'outer',
      call: { name: 'mystery', argsRaw: '{"path":"secret"}' },
      content: [{ type: 'text', text: 'Tool execution rejected by user' }],
      isError: true,
      error: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: '  scope\r\nwas not authorized  ' },
    })
    const view = render(<GenericToolCard {...props('mystery', denied)}
      getFileTriggerProps={() => ({})} />)
    expect(view.container.querySelector('[data-state="error"]')).not.toBeNull()
    fireEvent.click(view.getByRole('button'))
    expect(view.getByText('工具未执行。原因：scope was not authorized')).toBeTruthy()
    expect(view.queryByText('输入')).toBeNull()
    expect(view.getAllByText('输出')).toHaveLength(1)
    expect(stringify.mock.calls.some(([value]) => (
      typeof value === 'object' && value !== null && 'path' in value
    ))).toBe(false)
    expect(view.queryByText('Tool execution rejected by user')).toBeNull()
    expect(view.queryByText(/"path"/)).toBeNull()
  })
})
