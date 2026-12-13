/** The fixture draws a 16x16 square near the bottom right of a transparent 320x240 window. */
import assert from 'node:assert/strict'

/**
 * Capture the test overlay at half size while the document is already streaming.
 * @param options Live fixture, helper, receiver bindings and platform adapter.
 */
export async function checkOverlay({ source, helper, addon, adapter, windowId, until, messages }) {
  source.child.stdin.write('p\n')
  await until(windowId, 'transparent overlay opened')
  const bytes = 16 * 1024 * 1024
  const frames = []
  const receiver = addon.create(3, bytes, event => {
    if (event.type === 'connected') {
      addon.send(receiver.native, event.connectionId, JSON.stringify({ type: 'viewport', requestId: '1',
        viewport: { visible: true, width: 160, height: 120, version: 1, deviceScaleFactor: 1 } }))
    }
    if (event.type === 'frame') {
      frames.push({ crop: JSON.parse(event.metadata).crop, width: event.width, height: event.height })
      addon.release(receiver.native, event.deliveryId)
    }
  }, addon.createBudget(bytes), adapter, 3000)
  try {
    helper.child.stdin.write(JSON.stringify({ op: 'start', id: 'tile', cast: 'tile', tx: receiver.tx,
      windowId: windowId(), overlayPid: source.child.pid, frameRate: 15, resizeSettleMs: 0, connectTimeoutMs: 3000 }) + '\n')
    await until(() => messages.some(message => message.id === 'tile'), 'overlay start answered')
    assert.equal(messages.find(message => message.id === 'tile').ok, true)
    await until(() => frames.some(frame => frame.width > 1), 'overlay tile arrived')
    assert.deepEqual(frames.at(-1), { crop: [96, 56, 160, 120], width: 64, height: 64 })
    helper.child.stdin.write(JSON.stringify({ op: 'stop', id: 'stop-tile', cast: 'tile' }) + '\n')
    await until(() => messages.some(message => message.id === 'stop-tile'), 'overlay stopped')
  } finally {
    await addon.close(receiver.native)
  }
}
