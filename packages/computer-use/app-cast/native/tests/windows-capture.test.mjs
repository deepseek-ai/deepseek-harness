/** Built Windows helper, SDK receiver and a test-owned window on an interactive D3D11 desktop. */
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { checkOverlay } from './overlay-capture.mjs'

const path = relative => fileURLToPath(new URL(relative, import.meta.url))

async function until(condition, description) {
  const deadline = performance.now() + 5000
  while (!condition()) {
    assert.ok(performance.now() < deadline, description)
    await sleep(10)
  }
}

function launch(executable, onMessage) {
  const child = spawn(executable, [], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
  const exited = once(child, 'exit')
  createInterface({ input: child.stdout }).on('line', line => onMessage(JSON.parse(line)))
  return { child, async stop() { if (child.exitCode === null) child.kill(); await exited } }
}

test('a visible cast reports its window, redraws during resizing, settles at the new size and reports destruction of the source HWND', {
  skip: process.platform !== 'win32',
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cast-window-'))
  const fixture = join(dir, 'source.exe')
  let source, helper, receiver, addon
  try {
    execFileSync('cl.exe', ['/nologo', '/EHsc', '/std:c++17', path('window-source.cpp'), '/Fe' + fixture,
      '/link', 'user32.lib', 'gdi32.lib', 'dxgi.lib'], { cwd: dir, stdio: 'inherit' })
    let identity, overlay, destroyed = false, hidden = false
    source = launch(fixture, message => {
      if (message.closed) destroyed = true
      else if (message.hidden) hidden = true
      else if (message.overlay) overlay = message.overlay
      else identity = message
    })
    await until(() => identity, 'test window opened')
    addon = createRequire(import.meta.url)(path(`../../../../../apps/desktop/lib/native/win32-${process.arch}/frame-forwarding.node`))
    let connection, version = 0
    const frames = [], messages = []
    const viewport = width => {
      version++
      addon.send(receiver.native, connection, JSON.stringify({ type: 'viewport', requestId: String(version),
        viewport: { visible: true, width, height: width, version, deviceScaleFactor: 1 } }))
    }
    const bytes = 16 * 1024 * 1024
    receiver = addon.create(3, bytes, event => {
      if (event.type === 'connected') { connection = event.connectionId; viewport(160) }
      if (event.type === 'frame') {
        frames.push({ version: JSON.parse(event.metadata).generation, width: event.width })
        addon.release(receiver.native, event.deliveryId)
      }
    }, addon.createBudget(bytes), identity.adapter, 3000)
    helper = launch(path(`../bin/win32-${process.arch}/dsh-app-cast-helper.exe`), message => messages.push(message))
    helper.child.stdin.write(JSON.stringify({ op: 'start', id: 'empty', cast: 'empty', tx: receiver.tx, windowId: identity.empty,
      frameRate: 30, resizeSettleMs: 0, connectTimeoutMs: 3000 }) + '\n')
    await until(() => messages.some(message => message.id === 'empty'), 'empty capture area rejected')
    assert.equal(messages.find(message => message.id === 'empty')?.error?.code, 'window-not-found')
    for (const [sourceId, expected] of [[identity.menu, identity.windowId], [identity.nested, identity.windowId],
      [identity.document, identity.document], [identity.windowId, identity.windowId], [identity.empty, null]]) {
      helper.child.stdin.write(JSON.stringify({ op: 'resolveWindow', id: sourceId, windowId: sourceId, minWindowSize: 80 }) + '\n')
      await until(() => messages.some(message => message.id === sourceId), 'presentation window resolved')
      assert.deepEqual(messages.find(message => message.id === sourceId)?.result, { windowId: expected })
    }
    helper.child.stdin.write(JSON.stringify({ op: 'start', id: 'start', cast: 'test', tx: receiver.tx, windowId: identity.windowId,
      frameRate: 30, resizeSettleMs: 500, connectTimeoutMs: 3000 }) + '\n')
    await until(() => messages.some(message => message.id === 'start'), 'capture start answered')
    assert.deepEqual(messages.find(message => message.id === 'start'),
      { id: 'start', ok: true, result: { title: 'DSH capture test', width: 320, height: 240 } })
    helper.child.stdin.write(JSON.stringify({ op: 'start', id: 'wrong-owner', cast: 'other', tx: 'unused',
      windowId: identity.windowId, overlayPid: process.pid, frameRate: 15, resizeSettleMs: 0, connectTimeoutMs: 3000 }) + '\n')
    await until(() => messages.some(message => message.id === 'wrong-owner'), 'a foreign overlay window was rejected')
    assert.equal(messages.find(message => message.id === 'wrong-owner')?.error?.code, 'window-not-found')
    await until(() => frames.some(frame => frame.version === 1), 'first source frame arrived')
    await checkOverlay({ source, helper, addon, adapter: identity.adapter, windowId: () => overlay, until, messages })
    source.child.stdin.write('h')
    await until(() => hidden, 'nested menus hidden while the document remains open')
    const deadline = performance.now() + 5000
    while (new Set(frames.filter(frame => frame.version > 1 && frame.width === 160).map(frame => frame.version)).size < 3) {
      assert.ok(performance.now() < deadline, 'multiple viewport generations displayed before output resolution settled')
      viewport(version % 2 ? 190 : 200)
      await sleep(40)
    }
    viewport(220)
    await until(() => frames.some(frame => frame.version === version && frame.width === 220), 'static frame redrawn at the settled size')
    source.child.stdin.write('c')
    await until(() => destroyed, 'source HWND destroyed')
    await until(() => messages.some(message => message.event === 'ended' && message.reason === 'window-closed'),
      'source closure reported without another viewport request')
    assert.equal(source.child.exitCode, null)
    helper.child.stdin.write(JSON.stringify({ op: 'resolveWindow', id: 'gone', windowId: identity.windowId, minWindowSize: 80 }) + '\n')
    await until(() => messages.some(message => message.id === 'gone'), 'lookup of destroyed HWND answered')
    assert.equal(messages.find(message => message.id === 'gone')?.error?.code, 'window-not-found')
    helper.child.stdin.write(JSON.stringify({ op: 'start', id: 'closed', cast: 'closed', tx: 'unused', windowId: identity.windowId,
      frameRate: 30, resizeSettleMs: 0, connectTimeoutMs: 1000 }) + '\n')
    await until(() => messages.some(message => message.id === 'closed'), 'start for the destroyed window answered')
    assert.equal(messages.find(message => message.id === 'closed')?.error?.code, 'window-not-found')
  } finally {
    try {
      await Promise.all([source?.stop(), helper?.stop()])
      if (receiver) await addon.close(receiver.native)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
})
