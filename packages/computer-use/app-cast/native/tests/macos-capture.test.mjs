/** Native window resolution and capture. Only the helper tests require screen-recording permission. */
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

const path = relative => fileURLToPath(new URL(relative, import.meta.url))

async function until(condition, description) {
  const deadline = performance.now() + 8000
  while (!condition()) {
    assert.ok(performance.now() < deadline, description)
    await sleep(10)
  }
}

function launch(executable, onMessage, args = [], onDiagnostic) {
  const child = spawn(executable, args, { stdio: ['pipe', 'pipe', onDiagnostic ? 'pipe' : 'inherit'] })
  const exited = once(child, 'exit')
  createInterface({ input: child.stdout }).on('line', line => onMessage(JSON.parse(line)))
  if (onDiagnostic) createInterface({ input: child.stderr }).on('line', onDiagnostic)
  return { child, async stop() { if (child.exitCode === null) child.kill(); await exited } }
}

test('macOS reports only ancestors and captures an attached window independently', {
  skip: process.platform !== 'darwin',
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cast-parents-'))
  try {
    const fixture = join(dir, 'parents')
    execFileSync('swiftc', ['-O', path('../macos/PresentationWindow.swift'), path('../macos/Protocol.swift'),
      path('window-parents.swift'), '-o', fixture], { cwd: dir, stdio: 'inherit' })
    const result = JSON.parse(execFileSync(fixture, { cwd: dir, encoding: 'utf8', timeout: 30000 }))
    const { ids, resolved, ancestors, mixed, includeChildren } = result
    const [, overlay, document] = ids
    assert.equal(new Set(ids).size, 4)
    assert.deepEqual(resolved, ids)
    assert.deepEqual(ancestors, [[document, overlay].sort((a, b) => a - b), [document], [], []])
    assert.deepEqual(includeChildren, [false, false, true, true])
    // 5 follows both APIs through 3 and 2 to 1, excluding sibling 4. A cycle excludes self and 10 belongs to another process.
    assert.deepEqual(mixed, [[], [1], [1, 2], [1], [1, 2, 3], [7], [6], []])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a sharing indicator can reuse its marked window but cannot open a preview of its own', {
  skip: process.platform !== 'darwin',
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cast-resolve-'))
  const fixture = join(dir, 'source')
  let source, helper
  try {
    execFileSync('swiftc', ['-O', path('window-source.swift'), '-o', fixture], { cwd: dir, stdio: 'inherit' })
    let identity, tiny, indicator, nested
    source = launch(fixture, message => {
      if (message.tiny) tiny = message.tiny
      else if (message.indicator) indicator = message.indicator
      else if (message.nested) nested = message.nested
      else identity = message
    })
    await until(() => identity, 'test window opened')
    source.child.stdin.write('s\n')
    await until(() => tiny, 'small window opened')
    source.child.stdin.write('m\n')
    await until(() => indicator, 'sharing indicator opened')
    source.child.stdin.write('n\n')
    await until(() => nested, 'document with a nested button opened')
    const messages = []
    helper = launch(path(`../bin/darwin-${process.arch}/dsh-app-cast-helper`), message => messages.push(message))
    let skipped = false
    const resolve = async (id, windowId, minWindowSize) => {
      helper.child.stdin.write(JSON.stringify({ op: 'resolveWindow', id, windowId, lookupTimeoutMs: 5000,
        axTimeoutMs: 350, minWindowSize }) + '\n')
      await until(() => messages.some(message => message.id === id), `window lookup ${id} answered`)
      const answer = messages.find(message => message.id === id)
      if (answer.error?.code === 'permission-denied') { skipped = true; return undefined }
      assert.equal(answer.ok, true)
      if (windowId === indicator) assert.deepEqual(answer.result.ancestors, [identity.windowId])
      return answer.result.windowId
    }
    const merged = await resolve('indicator', indicator, 80)
    if (skipped) { t.skip('screen recording is not permitted for this process'); return }
    assert.equal(merged, null)
    assert.equal(await resolve('indicator-smallest', indicator, 10), null)
    assert.equal(await resolve('tiny', tiny, 80), null)
    // A window passes the same lookup when the bound is below its size, so size alone decides the answer.
    assert.equal(await resolve('tiny-unbounded', tiny, 10), tiny)
    assert.equal(await resolve('document', identity.windowId, 80), identity.windowId)
    // Only a direct child marks the indicator; a document holding a button of that title deeper presents itself.
    assert.equal(await resolve('nested', nested, 80), nested)
    // The bound applies to the window a preview presents, whichever window the operation accessed.
    assert.equal(await resolve('document-bounded', identity.windowId, 300), null)
    assert.equal(await resolve('indicator-bounded', indicator, 300), null)
    source.child.stdin.write('c\n')
  } finally {
    await Promise.all([source?.stop(), helper?.stop()])
    await rm(dir, { recursive: true, force: true })
  }
})

test('a visible cast arrives at the preview size, pauses while the preview resizes, redraws a static window at the settled size and reports closure', {
  skip: process.platform !== 'darwin',
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cast-window-'))
  const fixture = join(dir, 'source')
  let source, helper, receiver, addon
  try {
    execFileSync('swiftc', ['-O', path('window-source.swift'), '-o', fixture], { cwd: dir, stdio: 'inherit' })
    let identity, closed = false
    source = launch(fixture, message => {
      if (message.closed) closed = true
      else identity = message
    })
    await until(() => identity, 'test window opened')
    addon = createRequire(import.meta.url)(path(`../../../../../apps/desktop/lib/native/darwin-${process.arch}/frame-forwarding.node`))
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
        frames.push({ version: JSON.parse(event.metadata).generation, width: event.width, height: event.height })
        addon.release(receiver.native, event.deliveryId)
      }
    }, addon.createBudget(bytes), '', 3000)
    const diagnostics = []
    helper = launch(path(`../bin/darwin-${process.arch}/dsh-app-cast-helper`), message => messages.push(message), [],
      line => diagnostics.push(line))
    const captured = (width, height) => diagnostics.some(line => line.includes(`capture ${width}x${height}`))
    helper.child.stdin.write(JSON.stringify({ op: 'start', id: 'start', cast: 'test', tx: receiver.tx, windowId: identity.windowId,
      frameRate: 30, resizeSettleMs: 500, connectTimeoutMs: 3000 }) + '\n')
    await until(() => messages.some(message => message.id === 'start'), 'capture start answered')
    const started = messages.find(message => message.id === 'start')
    if (started.error?.code === 'permission-denied') { t.skip('screen recording is not permitted for this process'); return }
    assert.deepEqual(started, { id: 'start', ok: true, result: { title: 'DSH capture test', width: 320, height: 240 } })
    // The window is 320x240 points; a 160x160 viewport bounds the frame to 160x120 whatever the display scale.
    await until(() => frames.some(frame => frame.version === 1), 'first frame arrived')
    assert.deepEqual(frames.find(frame => frame.version === 1), { version: 1, width: 160, height: 120 })
    // The helper configures the stream at the capture size instead of letting WindowServer capture at native pixels
    // and scaling afterwards; a regression to native pixels shows up here even when forwarded frame sizes match.
    await until(() => captured(160, 120), 'stream configured at the 160x160 viewport capture size')
    const initialFrames = frames.length
    source.child.stdin.write('u\n')
    await until(() => frames.length > initialFrames && frames.at(-1).version === 1, 'updated window reached the same viewport')
    // Viewports arriving faster than resizeSettleMs supersede one another; the helper writes no frame until the last one
    // settles, so the preview keeps its last frame rather than showing intermediate sizes.
    const churn = []
    for (let step = 0; step < 6; step += 1) {
      viewport(step % 2 ? 190 : 200)
      churn.push(version)
      await sleep(40)
    }
    viewport(220)
    await until(() => frames.some(frame => frame.version === version && frame.width === 220 && frame.height === 165),
      'static window redrawn at the settled size')
    assert.deepEqual(frames.filter(frame => churn.includes(frame.version)), [], 'superseded viewports produced no frame')
    source.child.stdin.write('u\n')
    await until(() => frames.filter(frame => frame.version === version && frame.width === 220).length >= 2,
      'a new frame of the static window arrives at the capture size')
    // A viewport off the window's aspect ratio leaves floored dimensions: 190 wide against an ideal 142.5 high is
    // forwarded as 190x142 whatever the display scale, from the settled redraw and from a fresh capture alike.
    viewport(190)
    const floored = () => frames.filter(frame => frame.version === version && frame.width === 190 && frame.height === 142)
    await until(() => floored().length >= 1, 'off-ratio viewport redrawn at its floored capture size')
    await until(() => captured(190, 142), 'stream configured at the floored off-ratio capture size')
    const settledFrames = floored().length
    source.child.stdin.write('u\n')
    await until(() => floored().length > settledFrames, 'a new frame off the window aspect ratio arrives at its floored capture size')
    source.child.stdin.write('c\n')
    await until(() => closed, 'source window closed')
    await until(() => messages.some(message => message.event === 'ended' && message.reason === 'window-closed'),
      'window closure reported')
    assert.equal(source.child.exitCode, null)
  } finally {
    try {
      await Promise.all([source?.stop(), helper?.stop()])
      if (receiver) await addon.close(receiver.native)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
})
