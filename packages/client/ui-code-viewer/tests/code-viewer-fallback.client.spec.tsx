// @vitest-environment jsdom
/** Loading state, built-in plain-text fallback, onLoadFailure callback, and unmount race when editor.ts fails to load or mount. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { CodeViewer } from '../src/client/CodeViewer.tsx'
import type { CodeViewerProps } from '../src/client/CodeViewer.tsx'
import { en } from '../src/client/locales.ts'

const failure = vi.hoisted(() => ({ stage: 'load' as 'load' | 'mount' }))
vi.mock('../src/client/editor.ts', () => {
  if (failure.stage === 'load') throw new Error('chunk unavailable')
  return { PreviewEditor: function PreviewEditor() { throw new Error('editor failed to start') } }
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const text = 'const answer = 42'

const withoutKeyboard: Pick<CodeViewerProps, 'registerEditor' | 'useFindShortcut'> = {
  registerEditor: () => () => {},
  useFindShortcut: select => select(undefined),
}

function baseProps(overrides: Partial<CodeViewerProps> = {}): CodeViewerProps {
  return {
    code: text,
    path: 'source.ts',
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
    const view = render(<CodeViewer {...baseProps({ onLoadFailure })} />)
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

  it('falls back internally to readable plain text without onLoadFailure, and notifies onLoadFailure when provided', async () => {
    failure.stage = stage
    const withoutCallback = render(<CodeViewer {...baseProps({ wrap: false })} />)
    await act(async () => {})
    await waitFor(() => {
      const pre = withoutCallback.container.querySelector('pre[data-code-viewer-fallback]')
      expect(pre).not.toBeNull()
      expect(pre?.hasAttribute('data-wrap')).toBe(false)
      expect(pre?.querySelector('code')?.textContent).toBe(text)
    })
    expect(withoutCallback.container.querySelector('.cm-editor')).toBeNull()
    withoutCallback.unmount()

    const onLoadFailure = vi.fn()
    const scrollportRef = vi.fn()
    const withCallback = render(<CodeViewer {...baseProps({ wrap: true, onLoadFailure, scrollportRef })} />)
    await act(async () => {})
    await waitFor(() => { expect(onLoadFailure).toHaveBeenCalledTimes(1) })
    const pre = withCallback.container.querySelector('pre[data-code-viewer-fallback]')
    expect(pre?.hasAttribute('data-wrap')).toBe(true)
    expect(pre?.querySelector('code')?.textContent).toBe(text)
  })
})
