// @vitest-environment jsdom
/** A new file preview whose editor fails falls back to the default Code body through the slot error boundary. */
import { afterEach, expect, it, vi } from 'vitest'
import { act, waitFor } from '@testing-library/react'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SyncedConfigRef } from '@deepseek-ai/dsh-client-config/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import { apply as applyCode } from '../src/client/code/index.ts'
import { apply } from '../src/client/source/index.ts'
import { DocumentPreviewRegistry } from '../src/client/document/registry.ts'
import { documentTabInfoFactory } from '../src/client/document/contract.ts'
import { unservedConfigForms } from './fixtures.client.ts'

vi.mock('../src/client/source/source-preview.tsx', () => ({
  SourcePreview: () => { throw new Error('editor failed to start') },
}))

const CODE_ID = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code'
const SLOT = 'sidebar.right.tab.document'
let runtime: SlotTestRuntime | undefined

afterEach(async () => {
  await runtime?.dispose()
  runtime = undefined
  vi.restoreAllMocks()
})

it('renders the default Code body when the editor fails', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const rt = await SlotTestRuntime.create()
  runtime = rt
  const locale = new LocaleRuntime(rt.ctx)
  rt.ctx.provide('locale', locale)
  rt.slots.installLocale(locale)
  rt.ctx.provide('documentPreviews', new DocumentPreviewRegistry())
  rt.ctx.provide('configForms', unservedConfigForms())
  const synced = createSnapshotStore<boolean | undefined>(true, { flush: 'sync' })
  const newFilePreview: SyncedConfigRef<boolean | undefined> = {
    get: () => synced.getSnapshot(), getSnapshot: () => synced.getSnapshot(), subscribe: listener => synced.subscribe(listener),
  }
  const sessionId = 'fallback' as SessionId
  await rt.sessions.add({ id: sessionId })
  const reference = rt.sessions.retainFor(rt.ctx, sessionId)
  await reference.ready
  await rt.mount({ inject: ['slots', 'locale', 'documentPreviews'], apply: applyCode })
  await rt.mount({
    inject: ['slots', 'locale', 'documentPreviews', 'configForms'],
    apply: (ctx: Parameters<typeof apply>[0]) => { apply(ctx, newFilePreview) },
  })
  const text = 'const answer = 42'
  await rt.root.declare({
    [SLOT]: { kind: 'keyed', scope: 'session', inject: { hooks: { tabInfo: documentTabInfoFactory } } },
  }, ({ renderSlot, SessionProvider }) => (
    <SessionProvider session={reference}>
      {renderSlot(SLOT, {
        resourceAddress: sessionFileAddress(sessionId, 'source.ts'),
        content: { kind: 'text', text, pages: [{ offset: 1, text, lines: 1 }], eof: true },
        wrap: false, scrollportRef: vi.fn(), addResource: vi.fn(), setResources: vi.fn(),
      }, { entryKey: CODE_ID, hookContext: vi.fn() })}
    </SessionProvider>
  ))
  const slot = rt.renderRoot()
  await act(async () => {})
  await waitFor(() => { expect(slot.container.querySelector('[data-code-preview] .md-code-block')).not.toBeNull() })
  expect(slot.container.querySelector('.cm-editor')).toBeNull()
  expect(slot.container.textContent).toContain(text)
  expect(errors).toHaveBeenCalled()
})
