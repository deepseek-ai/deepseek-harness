// @vitest-environment jsdom
/** Loading state, onLoadFailure notification, empty failed render, and unmount race when editor.ts fails to load or mount. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { LazyCodeViewer } from '../src/client/LazyCodeViewer.tsx'
import type { CodeViewerProps } from '../src/client/LazyCodeViewer.tsx'
import { en } from '../src/client/locales.ts'

const failure = vi.hoisted(() => ({ stage: 'load' as 'load' | 'mount' | 'ok' }))
vi.mock('../src/client/code-viewer.tsx', async (importOriginal) => {
  if (failure.stage === 'load') throw new Error('chunk unavailable')
  return await importOriginal<typeof import('../src/client/code-viewer.tsx')>()
})
vi.mock('../src/client/editor.ts', () => ({
  PreviewEditor: class PreviewEditor {
    readonly view = { dom: document.createElement('div'), scrollDOM: document.createElement('div') }
    constructor() {
      if (failure.stage === 'mount') throw new Error('editor failed to start')
    }
    update(): void {}
    toggleSearch(): void {}
    run(): void {}
    copiedText(): string { return '' }
    revealLine = (): void => {}
    restoreScroll = (): void => {}
    destroy(): void {}
  },
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const text = 'const answer = 42'

const withoutKeyboard: Pick<CodeViewerProps, 'registerEditor' | 'retainEditor' | 'adoptEditor' | 'useFindShortcut' | 'useSaveShortcut' | 'useColorScheme'> = {
  registerEditor: () => () => {},
  retainEditor: () => {},
  adoptEditor: () => undefined,
  useFindShortcut: select => select(undefined),
  useSaveShortcut: select => select(undefined),
  useColorScheme: select => select('light'),
}

function baseProps(overrides: Partial<CodeViewerProps> = {}): CodeViewerProps {
  return {
    code: text,
    path: 'source.ts',
    onLoadFailure: vi.fn(),
    t: key => en[key as keyof typeof en],
    ...withoutKeyboard,
    ...overrides,
  }
}

// The first successful import is cached for later mounts, so each stage tests unmount race before falling back.
describe.each(['load', 'mount'] as const)('when the editor fails to %s', (stage) => {
  it('shows loading status before settling and ignores late settlement after unmount', async () => {
    failure.stage = stage
    const onLoadFailure = vi.fn()
    const view = render(<LazyCodeViewer {...baseProps({ onLoadFailure })} />)
    const status = view.container.querySelector('[data-code-viewer-loading]')
    expect(status).not.toBeNull()
    expect(status?.getAttribute('role')).toBe('status')
    expect(status?.getAttribute('aria-label')).toBe(en.loading)
    expect(status?.textContent).toBe(en.loading)
    view.unmount()
    await act(async () => { await vi.dynamicImportSettled() })
    expect(onLoadFailure).not.toHaveBeenCalled()
    expect(view.container.textContent).toBe('')
  })

  it('notifies onLoadFailure and renders nothing so the caller owns fallback presentation and scrolling', async () => {
    failure.stage = stage
    const onLoadFailure = vi.fn()
    const scrollportRef = vi.fn()
    const view = render(<LazyCodeViewer {...baseProps({ wrap: true, onLoadFailure, scrollportRef })} />)
    await act(async () => {})
    await waitFor(() => { expect(onLoadFailure).toHaveBeenCalledTimes(1) })
    expect(view.container.innerHTML).toBe('')
    expect(scrollportRef).not.toHaveBeenCalled()
  })
})

it('mounts cleanly on a subsequent viewer after prior chunk-load and editor-mount failures', async () => {
  failure.stage = 'ok'
  const onLoadFailure = vi.fn()
  const view = render(<LazyCodeViewer {...baseProps({ onLoadFailure })} />)
  await waitFor(() => { expect(view.container.querySelector('[data-code-viewer]')).not.toBeNull() })
  expect(onLoadFailure).not.toHaveBeenCalled()
})
