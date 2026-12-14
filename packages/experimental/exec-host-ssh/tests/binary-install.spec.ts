import { expect, it, vi } from 'vitest'
import { tryBinarySources } from '../src/bootstrap/binary-install.ts'

it.each([false, true])('propagates cancellation when a source settles after abort (rejects: %s)', async (rejects) => {
  const controller = new AbortController()
  const reason = new DOMException('Bootstrap cancelled', 'AbortError')
  const attempt = vi.fn(async () => {
    controller.abort(reason)
    if (rejects) throw new Error('SSH unavailable')
    return 'installed'
  })
  await expect(tryBinarySources(['first', 'second'], attempt, controller.signal, 'EXEC_HOST_SSH_BOOTSTRAP_FAILED', () => true))
    .rejects.toBe(reason)
  expect(attempt).toHaveBeenCalledTimes(1)
})
