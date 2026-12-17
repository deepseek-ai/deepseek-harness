// @vitest-environment jsdom
/** An editor that fails to load or mount leaves the loaded pages readable through the plain text renderer. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, waitFor } from '@testing-library/react'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import { apply } from '../src/client/code/index.ts'
import { DocumentPreviewRegistry } from '../src/client/document/registry.ts'
import { documentTabInfoFactory } from '../src/client/document/contract.ts'
import { harness } from './fixtures.client.ts'

const failure = vi.hoisted(() => ({ stage: 'load' as 'load' | 'mount' }))
vi.mock('../src/client/code/editor.ts', () => {
  if (failure.stage === 'load') throw new Error('chunk unavailable')
  return { PreviewEditor: function PreviewEditor() { throw new Error('editor failed to start') } }
})

const CODE_ID = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code'
const SLOT = 'sidebar.right.tab.document'
let runtime: SlotTestRuntime | undefined

afterEach(async () => {
  await runtime?.dispose()
  runtime = undefined
})

const text = 'const answer = 42'

async function open() {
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
  const { useTabInfo } = harness().props({ params: { line: 1 }, revision: 1 })
  await rt.root.declare({
    [SLOT]: { kind: 'keyed', scope: 'session', inject: { hooks: { tabInfo: documentTabInfoFactory } } },
  }, ({ renderSlot, SessionProvider }) => (
    <SessionProvider session={reference}>
      {renderSlot(SLOT, {
        resourceAddress: sessionFileAddress(sessionId, 'source.ts'),
        content: { kind: 'text', text, pages: [{ offset: 1, text, lines: 1 }], eof: true },
        wrap: false, scrollportRef: vi.fn(), addResource: vi.fn(), setResources: vi.fn(),
      }, { entryKey: CODE_ID, hookContext: useTabInfo })}
    </SessionProvider>
  ))
  return rt.renderRoot()
}

// The first successful import is kept for later bodies, so each stage unmounts before it falls back.
describe.each(['load', 'mount'] as const)('an editor that fails to %s', (stage) => {
  it('is ignored when its module settles after unmount', async () => {
    failure.stage = stage
    const slot = await open()
    slot.unmount()
    await act(async () => { await vi.dynamicImportSettled() })
    expect(slot.container.textContent).toBe('')
  })

  it('leaves the loaded text readable', async () => {
    failure.stage = stage
    const slot = await open()
    await act(async () => {})
    await waitFor(() => { expect(slot.container.querySelector('[data-textpreview-plain] [data-textpreview-target="1"]')).not.toBeNull() })
    expect(slot.container.querySelector('.cm-editor')).toBeNull()
    expect(slot.container.textContent).toContain(text)
  })
})
