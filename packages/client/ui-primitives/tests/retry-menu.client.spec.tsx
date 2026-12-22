// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useRetryMenu } from '../src/client/useRetryMenu.tsx'

afterEach(cleanup)

it('keeps retry distinct from a saved id, ignores pending retries and forwards ordinary choices', () => {
  const select = vi.fn()
  const retry = { failed: true, loading: false, message: 'Offline', retryLabel: 'Retry', loadingLabel: 'Loading', onRetry: vi.fn() }
  const { result, rerender } = renderHook((id: string) => useRetryMenu([{ id, label: 'Saved' }], select, retry), { initialProps: 'saved' })
  const id = result.current.footer![0]!.id
  rerender(id)
  const action = result.current.footer![0]!.id
  expect(action).not.toBe(id)
  act(() => { result.current.onSelect(id) })
  expect(select).toHaveBeenCalledWith(id)
  act(() => { result.current.onSelect(action) })
  act(() => { result.current.onSelect(action) })
  expect(retry.onRetry).toHaveBeenCalledOnce()
})
