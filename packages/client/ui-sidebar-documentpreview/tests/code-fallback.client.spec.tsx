// @vitest-environment jsdom
/** CodeBody delegates to the `code.viewer` Factory and falls back to plain text on absence or load failure. */
import { useEffect, useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, waitFor } from '@testing-library/react'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ComposedProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CodeViewerProps } from '@deepseek-ai/dsh-client-ui-code-viewer/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import { apply } from '../src/client/code/index.ts'
import { CodeBody } from '../src/client/code/CodeBody.tsx'
import { DocumentPreviewRegistry } from '../src/client/document/registry.ts'
import { documentTabInfoFactory } from '../src/client/document/contract.ts'
import type { DocumentContent } from '../src/client/document/contract.ts'
import { harness } from './fixtures.client.ts'

const CODE_ID = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code'
const SLOT = 'sidebar.right.tab.document'
let runtime: SlotTestRuntime | undefined

afterEach(async () => {
  await runtime?.dispose()
  runtime = undefined
})

const text = 'const answer = 42'

async function boot(options: { registerViewer?: boolean; failPaths?: ReadonlySet<string> } = {}) {
  const rt = await SlotTestRuntime.create()
  runtime = rt
  const locale = new LocaleRuntime(rt.ctx)
  rt.ctx.provide('locale', locale)
  rt.slots.installLocale(locale)
  rt.ctx.provide('documentPreviews', new DocumentPreviewRegistry())
  const sessionId = 'fallback' as SessionId
  await rt.sessions.add({ id: sessionId })
  const reference = rt.sessions.retainFor(rt.ctx, sessionId)
  await reference.ready
  await rt.mount({ inject: ['slots', 'locale', 'documentPreviews'], apply })

  if (options.registerViewer === true) {
    const failPaths = options.failPaths ?? new Set<string>()
    const findShortcut = createSnapshotStore(undefined, { flush: 'sync' })
    const colorScheme = createSnapshotStore<'light' | 'dark'>('light', { flush: 'sync' })
    const maxDiffHighlightLength = createSnapshotStore(30_000, { flush: 'sync' })
    function StubCodeViewer({ code, path, onLoadFailure }: CodeViewerProps) {
      useEffect(() => {
        if (path !== undefined && failPaths.has(path)) onLoadFailure()
      }, [path, onLoadFailure])
      return <div data-stub-code-viewer={path}>{code}</div>
    }
    rt.ctx.effect(() => rt.ctx.slots.registerFactory({
      name: 'code.viewer',
      scope: 'root',
      locale: 'codeViewer',
      inject: () => ({ registerEditor: () => () => {}, hooks: { findShortcut, colorScheme, maxDiffHighlightLength } }),
    }, StubCodeViewer))
  }

  const { useTabInfo } = harness().props({ params: { line: 1 }, revision: 1 })
  const state = createSnapshotStore<{
    resourceAddress: string
    content: DocumentContent
  }>({
    resourceAddress: sessionFileAddress(sessionId, 'source.ts'),
    content: { kind: 'text', text, pages: [{ offset: 1, text, lines: 1 }], eof: true },
  }, { flush: 'sync' })

  const subscribe = (listener: () => void) => state.subscribe(listener)
  const snapshot = () => state.getSnapshot()

  function Frame({ renderSlot, SessionProvider }: ComposedProps<'root', never, typeof SLOT, undefined, object>) {
    const current = useSyncExternalStore(subscribe, snapshot)
    return (
      <SessionProvider session={reference}>
        {renderSlot(SLOT, {
          resourceAddress: current.resourceAddress,
          content: current.content,
          wrap: false,
          scrollportRef: vi.fn(),
          addResource: vi.fn(),
          setResources: vi.fn(),
        }, { entryKey: CODE_ID, hookContext: useTabInfo })}
      </SessionProvider>
    )
  }

  await rt.root.declare({
    [SLOT]: { kind: 'keyed', scope: 'session', inject: { hooks: { tabInfo: documentTabInfoFactory } } },
  }, Frame)
  return {
    sessionId,
    view: rt.renderRoot(),
    setDocument: (resourceAddress: string, content: DocumentContent) => {
      act(() => { state.set({ resourceAddress, content }) })
    },
  }
}

describe('CodeBody fallback and address validation', () => {
  it('rejects malformed file addresses and renders nothing for non-text content', async () => {
    const h = harness()
    const base = h.props()
    expect(() => CodeBody({
      ...base,
      resourceAddress: 'not-a-file-address',
      content: { kind: 'text', text, pages: [{ offset: 1, text, lines: 1 }], eof: true },
      wrap: false,
      scrollportRef: vi.fn(),
      addResource: vi.fn(),
      setResources: vi.fn(),
    })).toThrow('not a file address')

    const { sessionId, view, setDocument } = await boot({ registerViewer: true })
    expect(view.container.querySelector('[data-stub-code-viewer="source.ts"]')?.textContent).toBe(text)
    setDocument(sessionFileAddress(sessionId, 'binary.bin'), { kind: 'bytes', data: new Uint8Array() })
    expect(view.container.textContent).toBe('')
  })

  it('renders TextBody when the code.viewer Factory is not registered', async () => {
    const { view } = await boot({ registerViewer: false })
    expect(view.container.querySelector('[data-textpreview-plain] [data-textpreview-target="1"]')).not.toBeNull()
    expect(view.container.textContent).toContain(text)
  })

  it('switches to TextBody on onLoadFailure and resets failure state when switching files', async () => {
    const { sessionId, view, setDocument } = await boot({
      registerViewer: true,
      failPaths: new Set(['source.ts']),
    })
    await waitFor(() => {
      expect(view.container.querySelector('[data-textpreview-plain] [data-textpreview-target="1"]')).not.toBeNull()
    })
    expect(view.container.querySelector('[data-stub-code-viewer]')).toBeNull()
    expect(view.container.textContent).toContain(text)

    // Switching to another file resets the per-address failure state and uses code.viewer again.
    const nextText = 'export const next = true'
    setDocument(sessionFileAddress(sessionId, 'next.ts'), {
      kind: 'text', text: nextText, pages: [{ offset: 1, text: nextText, lines: 1 }], eof: true,
    })
    await waitFor(() => {
      expect(view.container.querySelector('[data-stub-code-viewer="next.ts"]')?.textContent).toBe(nextText)
    })
    expect(view.container.querySelector('[data-textpreview-plain]')).toBeNull()
  })
})
