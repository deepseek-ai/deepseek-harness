// @vitest-environment jsdom
import { syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import { apply as applyMenus, inject as injectMenus } from '@deepseek-ai/dsh-client-ui-context-menu/client'

import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { ISession } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import {
  apply as applyChat, inject as injectChat, type ToolResultNode,
} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SlotTestRuntime, contextMenuHook, stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { toolFileInject, toolFileTarget } from '../src/client/tool/file-menu.ts'
import { ReadRow } from '../src/client/tool/toolviews/read-row.tsx'
import { WebRow } from '../src/client/tool/toolviews/web-row.tsx'
import { useDisclosure } from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/use-disclosure.ts'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { apply as applyConversation, inject as injectConversation } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { apply as applyTool, inject as injectTool } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { toolSessionEvents } from './tool-fixtures.client.ts'

const SID = 's1' as SessionId
// jsdom omits font loading events used by the resident composer.
const fonts = Object.getOwnPropertyDescriptor(document, 'fonts')

/** jsdom has no ResizeObserver; the composer seat publishes its height through one. */
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  if (fonts === undefined) Reflect.deleteProperty(document, 'fonts')
  else Object.defineProperty(document, 'fonts', fonts)
})
// The chat store persists under its declared key; clear between cases.
beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  Object.defineProperty(document, 'fonts', { configurable: true, value: new EventTarget() })
})

const toolResult = (
  seq: number,
  callId: string,
  name: string,
  args = '{"command":"make build","description":"Build"}',
  over: Partial<ToolResultNode> = {},
): ToolResultNode => {
  const call = over.call === undefined ? { name, argsRaw: args } : over.call
  return {
    kind: 'tool-result', seq, time: seq * 1_000, callId,
    name: call?.name ?? '', args: call === null ? PartialArguments.EMPTY : PartialArguments.fromText(call.argsRaw),
    call,
    callTime: seq * 1_000 - 500,
    content: [], isError: false, subCalls: [], ...over,
  }
}

/** Test-owned AppFrame role: declares and renders the resident conversation area. */
type AppRootProps = PropsRenderSlots<'main'>
function AppRoot({ renderSlot }: AppRootProps) {
  return <>{renderSlot('main', {}, { entryKey: 'conversation' })}</>
}

const LAYOUT_CHILDREN = {
  'main': { kind: 'keyed', scope: 'root' },
} as const

/**
 * Real-stack bench: SlotTestRuntime with the session/layout doubles at the
 * service boundaries only, the package apply on its own
 * fiber, and the test AppFrame occupying 'root'.
 */
async function bench(nodes: ToolResultNode[]) {
  const runtime = await SlotTestRuntime.create()
  runtime.ctx.provide('fileDrag', { actions: { prepare: async () => ({ start: () => true, release: () => {} }), reportFailure: () => {} }, read: () => undefined } satisfies import('@deepseek-ai/cordis').Context['fileDrag'])
  const open = vi.fn(async () => ({ ok: true, value: { opened: true } }))
  runtime.remote.provideNamespaces({ session: {}, desktopFiles: { open } })
  runtime.ctx.provide('configForms', { developerTools: { enabled: createSnapshotStore(true) }, get: () => stubConfigForm().scope } as never)
  const layout = { openDetails: vi.fn(), closeDetails: vi.fn() }
  runtime.ctx.provide('connection', { state: createSnapshotStore('connected') } as never)
  runtime.ctx.provide('layout', layout)
  const sidebarRight = { openResource: vi.fn<(address: string) => void>() }
  runtime.ctx.provide('sidebarRight', sidebarRight as never)
  runtime.ctx.provide('uiWorkspace', {
    openWorkspace: vi.fn(async (_workspaceId: WorkspaceId, beforeOpen: (id: SessionId) => void) => {
      beforeOpen(SID)
    }),
    openSession: vi.fn(),
  } as never)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.provide('shortcuts', { catalog: createSnapshotStore([]) })
  await runtime.mount({ inject: [...injectMenus], apply: applyMenus }, syncedConfig({ resolutionTimeoutMs: 1000 }))
  await runtime.sessions.add({
    id: SID,
    summary: { title: 'S', displayTitle: 'S', cwd: '/w' },
    events: toolSessionEvents(nodes),
    session: {
      loadOlder: vi.fn<ISession['loadOlder']>(),
      prompt: vi.fn<ISession['prompt']>(async () => ({ ok: true, value: { accepted: true } })),
    },
  })
  await runtime.sessions.retainFor(runtime.ctx, SID, { source: 'mainView', facets: { conversation: true } }).ready
  await runtime.root.declare(LAYOUT_CHILDREN, AppRoot)
  await runtime.mount({ inject: [...injectConversation], apply: applyConversation }, syncedConfig({ busyEnter: 'queue', maxConcurrentFileUploads: 2 }))
  await runtime.mount({ inject: [...injectChat], apply: applyChat })
  await runtime.mount({ inject: [...injectTool], apply: applyTool })
  return { runtime, slots: runtime.slots, layout, open, sidebarRight }
}

describe('keyed toolview hole through the real machinery', () => {
  it('uses toolview Slot capabilities without a Markdown provider and resolves paths at the gesture', async () => {
    const b = await bench([])
    try {
      const opened = vi.spyOn(b.runtime.ctx.contextMenus, 'open')
      const block = toolResult(3, 'read-file', 'read', '{"file_path":"src/a.ts","offset":42}')
      const fileEntry = b.runtime.slots.entries('tool.call.toolview').find(entry => entry.options.key === 'read')!
      const resolveFilePath = fileEntry.inject!(SID as never).resolveFilePath as (path: string) => string
      const props = {
        sessionId: SID, toolName: 'read', callId: block.callId, phase: 'result', block, useDisclosure,
        useContextMenu: contextMenuHook((target, point) => { b.runtime.ctx.contextMenus.open(target, point) }),
        resolveFilePath, openFile: vi.fn(), t: b.runtime.ctx.locale.bind('conversation'),
      } as Parameters<typeof ReadRow>[0]
      const view = render(<ReadRow {...props} />)
      await b.runtime.sessions.setProjection(SID, 'workingDirectory', '/w/moved')
      const file = view.getByRole('button', { name: 'src/a.ts' })
      fireEvent.contextMenu(file, { clientX: 12, clientY: 34 })
      expect(opened).toHaveBeenLastCalledWith({ kind: 'file', value: { sessionId: SID, path: '/w/moved/src/a.ts', line: 42 } }, { x: 12, y: 34 })
      await b.runtime.sessions.setProjection(SID, 'workingDirectory', null)
      fireEvent.keyDown(file, { key: 'F10', shiftKey: true })
      expect(opened).toHaveBeenLastCalledWith({ kind: 'file', value: { sessionId: SID, path: '/w/src/a.ts', line: 42 } }, { x: 0, y: 0 })
      expect(props.openFile).not.toHaveBeenCalled()
      expect(view.container.querySelector('[aria-expanded="true"]')).toBeNull()
      view.rerender(<WebRow {...props} renderFactorySlot={() => null} phase="result" toolName="web_fetch"
        block={toolResult(4, 'url', 'web_fetch', '{"url":"https://example.com/file"}')} />)
      const url = view.getByRole('link')
      fireEvent.contextMenu(url, { clientX: 56, clientY: 78 })
      fireEvent.keyDown(url, { key: 'F10', shiftKey: true })
      expect(opened).toHaveBeenLastCalledWith({ kind: 'url', value: { sessionId: SID, url: 'https://example.com/file' } }, { x: 0, y: 0 })
      expect(opened).toHaveBeenCalledTimes(4)
      expect(view.container.querySelector('[aria-expanded="true"]')).toBeNull()
      const absent = toolFileInject(b.runtime.ctx)('missing' as SessionId)
      expect(absent.resolveFilePath('file.ts')).toBe('file.ts')
      expect(absent.resolveFileHost?.()).toBeUndefined()
      const bound = toolFileInject(b.runtime.ctx)(SID)
      await b.runtime.sessions.setProjection(SID, 'workingDirectoryHost', { id: 'build', cwd: '/remote' })
      expect(toolFileTarget(SID, 'file.ts', bound.resolveFilePath, bound.resolveFileHost)).toEqual({
        kind: 'file', value: { sessionId: SID, path: '/remote/file.ts', hostId: 'build' },
      })
    } finally {
      await b.runtime.dispose()
    }
  })

  it('dispatches registered rows by entryKey and unregistered tools to the GenericToolCard fallback', async () => {
    const b = await bench([
      toolResult(3, 'c1', 'bash'),
      toolResult(4, 'c2', 'mystery', '{"n":1}'),
    ])
    const view = b.runtime.renderRoot()
    // bash: the sample plugin's keyed registration took the row (root
    // session → global arm, decided inside the component off useSessions).
    expect(view.container.querySelector('[data-sample="bash"]')).not.toBeNull()
    expect(view.getByText('Bash')).toBeTruthy()
    expect(view.getByText('Build')).toBeTruthy()
    // mystery: no registration under that key → render-site fallback.
    expect(view.getByText('Tool call')).toBeTruthy()
    await b.runtime.dispose()
  })

  it.each([
    ['document_render', 'Render document'],
    ['document_convert', 'Convert document'],
    ['document_recalculate', 'Recalculate workbook'],
    ['office_render', 'Render document'],
    ['office_convert', 'Convert document'],
  ])('dispatches %s to its Office row through the real call tree', async (name, title) => {
    const output = `${name} result`
    const args = { input: 'input.xlsx', ...name.endsWith('_render') ? {} : { format: 'xlsx' } }
    const b = await bench([
      toolResult(3, 'office-call', name, JSON.stringify(args), {
        meta: { path: '/w/input.xlsx' }, content: [{ type: 'text', text: output }],
      }),
    ])
    try {
      const view = b.runtime.renderRoot()
      expect(view.getByText(title)).toBeTruthy()
      expect(view.queryByText('Tool call')).toBeNull()
      expect(view.getByRole('button', { name: name.endsWith('_render') ? 'input.xlsx' : 'input.xlsx → xlsx' })).toBeTruthy()
      fireEvent.click(view.container.querySelector('[data-expandable]')!)
      expect(view.getByText(output)).toBeTruthy()
    } finally { await b.runtime.dispose() }
  })

  it('renders Auto denial copy through the real machinery', async () => {
    const b = await bench([
      toolResult(
        3,
        'bash-1',
        'bash',
        '{"command":"rm -rf build","description":"Clean"}',
        {
          content: [{ type: 'text', text: 'Tool execution rejected by user' }],
          isError: true,
          error: {
            name: 'AutoReviewDeniedError',
            code: 'AUTO_REVIEW_DENIED',
            reason: '  precise scope\r\nwas not authorized  ',
          },
        },
      ),
    ])
    const view = b.runtime.renderRoot()

    expect(view.getByText('Clean')).toBeTruthy()
    expect(view.container.querySelector('[data-state="error"]')).not.toBeNull()
    expect(view.queryByText('Tool execution rejected by user')).toBeNull()
    const row = view.container.querySelector<HTMLElement>('[data-expandable]')
    expect(row).not.toBeNull()
    fireEvent.click(row!)

    expect(view.queryByText('IN')).toBeNull()
    expect(view.getByText('OUT')).toBeTruthy()
    expect(view.getByText('Tool was not executed. Reason: precise scope was not authorized')).toBeTruthy()
    expect(view.queryByText('Tool execution rejected by user')).toBeNull()
    await b.runtime.dispose()
  })

  it('does not let external skill or Cordis keyed rows hide an Auto denial', async () => {
    const denied = (seq: number, callId: string, name: string) => toolResult(
      seq,
      callId,
      name,
      '{}',
      {
        content: [{ type: 'text', text: 'Tool execution rejected by user' }],
        isError: true,
        error: {
          name: 'AutoReviewDeniedError',
          code: 'AUTO_REVIEW_DENIED',
          reason: 'outside the authorized scope',
        },
      },
    )
    const b = await bench([
      denied(3, 'skill-1', 'skill'),
      denied(4, 'cordis-1', 'cordis_define'),
    ])
    b.slots.register(
      { name: 'tool.call.toolview', key: 'skill' },
      () => <div data-testid="external-skill-row" />,
    )
    b.slots.register(
      { name: 'tool.call.toolview', key: 'cordis_define' },
      () => <div data-testid="external-cordis-row" />,
    )

    const view = b.runtime.renderRoot()
    expect(view.queryByTestId('external-skill-row')).toBeNull()
    expect(view.queryByTestId('external-cordis-row')).toBeNull()
    expect(view.container.querySelectorAll('[data-state="error"]')).toHaveLength(2)
    await b.runtime.dispose()
  })

  it('shows call annotations in the row of every built-in view and of an external view built on DisclosureRow, until the entry leaves', async () => {
    const calls: [string, string, string][] = [
      ['a-bash', 'bash', '{"command":"ls","description":"List"}'],
      ['a-generic', 'mystery', '{"n":1}'],
      ['a-read', 'read', '{"file_path":"/w/a.ts"}'],
      ['a-image', 'read_image', '{"file_path":"/w/a.png"}'],
      ['a-grep', 'grep', '{"pattern":"x"}'],
      ['a-web', 'web_fetch', '{"url":"https://example.com"}'],
      ['a-write', 'write', '{"file_path":"/w/b.ts","content":"x"}'],
      ['a-todo', 'todo_write', '{"todos":[]}'],
      ['a-office', 'office_render', '{"input":"a.xlsx"}'],
      ['a-agent', 'list_agents', '{}'],
      ['a-ask', 'ask_user_question', '{"questions":[]}'],
      // An external view built on DisclosureRow.
      ['a-row', 'external_row', '{}'],
    ]
    const b = await bench([
      ...calls.map(([callId, name, args], index) => toolResult(index + 3, callId, name, args)),
      toolResult(40, 'a-bare', 'external_bare', '{}'),
    ])
    try {
      b.slots.register({ name: 'tool.call.toolview', key: 'external_row' }, () => (
        <DisclosureRow icon={null} title="External" open expandable expandOnRowClick onToggle={() => {}}>
          <DisclosureRow icon={null} title="Nested" open={false} expandable={false} onToggle={() => {}} />
        </DisclosureRow>
      ))
      b.slots.register({ name: 'tool.call.toolview', key: 'external_bare' }, () => <div data-testid="external-bare-row" />)
      const dispose = b.slots.register(
        { name: 'tool.call.annotation', id: 'test-annotation' },
        ({ callId, toolName }) => <span data-testid={`annotation-${callId}`}>{`${toolName} reviewed`}</span>,
      )
      const view = b.runtime.renderRoot()
      for (const [callId, name] of calls) {
        // Once per call: a row nested in an expanded body does not repeat it.
        const [annotation, ...repeated] = view.getAllByTestId(`annotation-${callId}`)
        expect(repeated).toEqual([])
        expect(annotation!.textContent).toBe(`${name} reviewed`)
        expect(annotation!.closest('[data-chat-call-id]')?.getAttribute('data-chat-call-id')).toBe(callId)
        expect(annotation!.closest('[data-expandable], [role="button"]')).toBeNull()
        expect(annotation!.closest('[data-disclosure-accessory]')).not.toBeNull()
      }
      // A view that is not built on DisclosureRow shows no annotation.
      expect(view.getByTestId('external-bare-row')).toBeTruthy()
      expect(view.queryByTestId('annotation-a-bare')).toBeNull()
      dispose()
      await Promise.resolve()
      view.rerender(<></>)
      expect(b.runtime.renderRoot().queryByTestId('annotation-a-bash')).toBeNull()
    } finally {
      await b.runtime.dispose()
    }
  })

  it('renders top-level Cordis calls with lifecycle titles over the generic variants', async () => {
    const b = await bench([
      toolResult(3, 'cordis-1', 'cordis_runtime_inspect', '{"what":"api","name":"tools"}'),
      toolResult(4, 'cordis-2', 'cordis_run', '{"id":"dyn-2"}'),
      toolResult(5, 'cordis-3', 'cordis_stop', '{"id":"dyn-2"}'),
      toolResult(6, 'cordis-4', 'cordis_undefine', '{"id":"dyn-2"}'),
    ])
    const view = b.runtime.renderRoot()

    // Every one of these rows is user-visible on each model define/run, so each
    // names its act and carries the package id rather than falling back to the
    // generic "Tool call · <name> · <id>" row.
    const rowText = (name: string) => view.container.querySelector(`[data-tool="${name}"]`)?.textContent
    expect(rowText('cordis_runtime_inspect')).toContain('Query Cordis environment')
    expect(rowText('cordis_run')).toContain('Run Cordis Plugindyn-2')
    expect(rowText('cordis_stop')).toContain('Stop Cordis Plugindyn-2')
    expect(rowText('cordis_undefine')).toContain('Remove Cordis Plugindyn-2')
    // No run-control verb is a code row; the program is cordis_define's, and its
    // own keyed card owns that rendering.
    expect(view.container.querySelector('[data-variant="code"]')).toBeNull()
    await b.runtime.dispose()
  })

  it('file-path clicks travel owner openFile → chat inject → the right Sidebar', async () => {
    const b = await bench([toolResult(3, 'c1', 'read', '{"path":"src/a.ts"}')])
    const view = b.runtime.renderRoot()
    view.getByText('src/a.ts').click()
    await vi.waitFor(() => {
      expect(b.sidebarRight.openResource).toHaveBeenCalledWith('dsh-resource://file/session/s1//w/src/a.ts')
    })
    // Nothing on this path reaches the local machine any more.
    expect(b.open).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('bash summary clicks open nothing at all', async () => {
    const b = await bench([toolResult(3, 'c1', 'bash')])
    const view = b.runtime.renderRoot()
    view.getByText('Build').click()
    expect(b.sidebarRight.openResource).not.toHaveBeenCalled()
    expect(b.open).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('a live keyed registration takes over its tool row and unload reverts to the fallback', async () => {
    const b = await bench([toolResult(3, 'c2', 'mystery', '{"n":1}')])
    const view = b.runtime.renderRoot()
    expect(view.getByText('Tool call')).toBeTruthy()
    let dispose = (): void => {}
    dispose = b.slots.register(
      { name: 'tool.call.toolview', key: 'mystery' },
      () => <div data-testid="mystery-row" />)
    await b.runtime.flush()
    // Per-key version tick: the row flipped without a remount of the view.
    expect(view.getByTestId('mystery-row')).toBeTruthy()
    expect(view.queryByText('Tool call')).toBeNull()
    dispose()
    await b.runtime.flush()
    expect(view.queryByTestId('mystery-row')).toBeNull()
    expect(view.getByText('Tool call')).toBeTruthy()
    await b.runtime.dispose()
  })

  it('a duplicate key registration fails loud at load', async () => {
    const b = await bench([])
    expect(() => b.slots.register(
      { name: 'tool.call.toolview', key: 'bash' },
      () => null,
    )).toThrow(/key "bash"/)
    await b.runtime.dispose()
  })

  it('the inject channel feeds (sessionId) => I into the row component', async () => {
    const b = await bench([toolResult(3, 'c3', 'probe', '{"x":1}')])
    const poked: string[] = []
    b.slots.register({
      name: 'tool.call.toolview',
      key: 'probe',
      // Two-way business face: data derived from the session id out, a
      // callback closing over it back in — the askuser-pattern inject shape.
      inject: (sessionId: SessionId) => ({
        mark: `for:${sessionId}`,
        poke: () => { poked.push(sessionId) },
      }),
    }, ({ mark, poke }: ToolCallViewProps & { mark: string; poke: () => void }) => (
      <button data-testid="probe-row" onClick={poke}>{mark}</button>
    ))
    const view = b.runtime.renderRoot()
    const row = view.getByTestId('probe-row')
    expect(row.textContent).toBe(`for:${SID}`)
    row.click()
    expect(poked).toEqual([SID])
    await b.runtime.dispose()
  })
})

describe('registrant declaration injection', () => {
  it('runs a registrant before ui-tool and waits on the actual toolview declaration', async () => {
    const runtime = await SlotTestRuntime.create()
    runtime.ctx.provide('fileDrag', { actions: { prepare: async () => ({ start: () => true, release: () => {} }), reportFailure: () => {} }, read: () => undefined } satisfies import('@deepseek-ai/cordis').Context['fileDrag'])
    runtime.remote.provideNamespaces({
      session: {},
    })
    runtime.ctx.provide('configForms', { developerTools: { enabled: createSnapshotStore(true) }, get: () => stubConfigForm().scope } as never)
    runtime.ctx.provide('connection', { state: createSnapshotStore('connected') } as never)
    runtime.ctx.provide('layout', { openDetails: vi.fn(), closeDetails: vi.fn() })
    runtime.ctx.provide('sidebarRight', { openResource: vi.fn() } as never)
    runtime.ctx.provide('uiWorkspace', {
      openWorkspace: vi.fn(async (_workspaceId: WorkspaceId, beforeOpen: (id: SessionId) => void) => {
        beforeOpen(SID)
      }),
      openSession: vi.fn(),
    } as never)
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    runtime.ctx.provide('shortcuts', { catalog: createSnapshotStore([]) })
    await runtime.mount({ inject: [...injectMenus], apply: applyMenus }, syncedConfig({ resolutionTimeoutMs: 1000 }))
    await runtime.root.declare(LAYOUT_CHILDREN, AppRoot)

    // Third-party posture, mounted BEFORE ui-conversation. Plugin apply runs,
    // while slots.inject waits for the declaration itself.
    let applyRuns = 0
    const registrantApply = (registrantCtx: typeof runtime.ctx): void => {
      applyRuns += 1
      registrantCtx.slots.inject('tool.call.toolview', () => registrantCtx.slots.register(
        { name: 'tool.call.toolview', key: 'late' }, () => null))
    }
    const late = runtime.ctx.use({
      name: 'late-registrant',
      inject: ['slots'],
      apply: registrantApply,
    })
    await Promise.resolve()
    await late.await()
    expect(applyRuns).toBe(1)
    expect(runtime.slots.entries('tool.call.toolview')).toHaveLength(0)

    // Mounting the package declares the slot and activates the waiting entry.
    await runtime.mount({ inject: [...injectConversation], apply: applyConversation }, syncedConfig({ busyEnter: 'queue', maxConcurrentFileUploads: 2 }))
    await runtime.mount({ inject: [...injectChat], apply: applyChat })
    await runtime.mount({ inject: [...injectTool], apply: applyTool })
    expect(runtime.slots.entries('tool.call.toolview').map(e => e.options.key))
      .toEqual(expect.arrayContaining(['bash', 'late']))
    await runtime.dispose()
  })
})
