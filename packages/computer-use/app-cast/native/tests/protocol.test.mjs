/** Exercise the built helper over stdio without requesting screen capture. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('helper announces its protocol, rejects an incomplete start, one without a windowId and a window lookup without a minimum size, and stops an absent cast', {
  skip: !['darwin', 'win32'].includes(process.platform),
}, () => {
  const suffix = process.platform === 'win32' ? '.exe' : ''
  const helper = process.env.DSH_APP_CAST_HELPER
    ?? fileURLToPath(new URL(`../bin/${process.platform}-${process.arch}/dsh-app-cast-helper${suffix}`, import.meta.url))
  const input = [
    { id: 'incomplete', op: 'start', cast: 'absent' },
    { id: 'target', op: 'start', cast: 'target', tx: 'unused', frameRate: 30, resizeSettleMs: 0, connectTimeoutMs: 1000,
      target: { windowId: '1' } },
    { id: 'unbounded', op: 'resolveWindow', windowId: '1', lookupTimeoutMs: 1000, axTimeoutMs: 100 },
    { id: 'stop', op: 'stop', cast: 'absent' },
  ].map(command => JSON.stringify(command)).join('\n') + '\n'
  const child = spawnSync(helper, [], { input, timeout: 10000, encoding: 'utf8' })
  if (child.error) throw child.error
  assert.equal(child.status, 0, child.stderr)
  const [ready, ...replies] = child.stdout.trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(ready, { event: 'ready', protocol: 1 })
  assert.equal(replies.length, 4)
  assert.equal(replies.find(reply => reply.id === 'incomplete')?.error.code, 'invalid-request')
  assert.equal(replies.find(reply => reply.id === 'target')?.error.code, 'invalid-request')
  assert.equal(replies.find(reply => reply.id === 'unbounded')?.error.code, 'invalid-request')
  assert.deepEqual(replies.find(reply => reply.id === 'stop'), { id: 'stop', ok: true, result: {} })
})
