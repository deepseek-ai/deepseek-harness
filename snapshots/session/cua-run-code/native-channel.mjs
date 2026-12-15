/** Native byte-stream fixture for CUA program composition and recorded replay. */
import { PassThrough, Writable } from 'node:stream'
import { finished } from 'node:stream/promises'

export const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC'

/**
 * @param selectorPid Process ID accepted by getApp, when the fixture supports PID selection.
 * @returns An isolated desktop substitute and its observable native requests.
 */
export function createNativeFixture(selectorPid) {
  const calls = []
  const events = []
  const state = { count: 0, openedChannels: 0, closedChannels: 0 }
  const held = []
  let controlled
  let nextHeldClick
  const bounds = { x: 40, y: 60, width: 320, height: 200 }
  const window = { windowId: '7', appName: 'Fixture', title: 'CUA fixture', bounds, isOnScreen: true, onCurrentSpace: true }

  function createChannel() {
    const connection = ++state.openedChannels
    const stdout = new PassThrough()
    let acquired = false
    let generation = 0
    let observed
    let lastNumberedCount
    let blocked
    let heldCallId
    function heldIndex(params, kind, key) {
      return held.findIndex(press => press.connection === connection && press.kind === kind && press.key === key
        && press.appHandle === params.appHandle && press.windowId === params.windowId)
    }
    function dispatch(method, params) {
      if (method === 'getHeldInputs') return held.filter(press => press.connection === connection).map(press => {
        const { appHandle, windowId, mode } = press
        if (press.kind === 'mouse') return { kind: 'mouse', button: press.key, appHandle, windowId, mode }
        if (windowId === undefined) return { kind: 'key', key: press.key, appHandle, mode: 'application' }
        return { kind: 'key', key: press.key, appHandle, windowId, mode }
      })
      if (method === 'releaseHeldInputs') {
        const released = dispatch('getHeldInputs', params).reverse()
        for (let index = held.length - 1; index >= 0; index--) {
          const press = held[index]
          if (press.connection === connection) {
            events.push(`${press.key}:up`)
            held.splice(index, 1)
          }
        }
        return released
      }
      if (method === 'getCapabilities') return { sessionLocked: false, permissions: { accessibility: true, screenRecording: true } }
      if (method === 'listApps') return [{ id: 'test.fixture', identity: null, name: 'Fixture', isRunning: true, pid: selectorPid ?? null }]
      if (method === 'findApps') return [{ id: 'test.fixture', identity: null, displayName: 'Fixture', isRunning: true,
        ...(selectorPid === undefined ? {} : { pid: selectorPid }) }]
      if (method === 'getApp') {
        if (params.selector !== 'test.fixture' && (selectorPid === undefined || params.selector !== String(selectorPid))) {
          throw new Error('Unknown fixture application selector')
        }
        acquired = true
        return { appHandle: 'fixture-app', name: 'Fixture', bundleId: 'test.fixture', running: true,
          authorization: { id: 'a'.repeat(64), name: 'Fixture', executablePath: '/fixture/app' } }
      }
      if (!acquired || params.appHandle !== 'fixture-app') throw new Error('Acquire the application before using its handle')
      if (method === 'sendKeyEvent' || method === 'toggleMouse') {
        const key = params.key ?? params.mouseButton
        const kind = method === 'sendKeyEvent' ? 'key' : 'mouse'
        const index = heldIndex(params, kind, key)
        if (params.direction === 'down' && index < 0) held.push({ connection, key, kind, appHandle: params.appHandle,
          windowId: params.windowId, mode: params.useSystemInput ? 'system' : 'window' })
        if (params.direction === 'up') {
          if (index < 0) throw new Error('Input was not held by this connection')
          held.splice(index, 1)
        }
        events.push(`${key}:${params.direction}`)
        return { dispatched: true }
      }
      if (method === 'listWindows') return [window]
      if (method === 'getState') {
        observed = `fixture-snapshot-${++generation}`
        const tree = `- [0] AXButton "Increment"\n- AXStaticText "Count: ${state.count}"`
        let output = tree
        if (params.showDiff || lastNumberedCount !== undefined) {
          const row = '1 AXStaticText "Count: ' + state.count + '"'
          const target = ' for Window: "CUA fixture"'
          output = !params.showDiff || lastNumberedCount === undefined ? '0 AXButton "Increment"\n' + row
            : lastNumberedCount === state.count ? 'There has been no change in the accessibility tree' + target + '.'
            : 'The following is a diff from the previous accessibility tree' + target
              + '.\n~' + row
          lastNumberedCount = state.count
        }
        return { appHandle: 'fixture-app', windowId: params.windowId ?? null, snapshotId: observed,
          tree: output, windows: [window], truncated: false }
      }
      if (method === 'click') {
        if (params.snapshotId !== observed || params.elementId !== '0') throw new Error('Use the latest Increment element')
        state.count++
        return { dispatched: true }
      }
      if (method === 'screenshot') return { windowId: params.windowId, mimeType: 'image/png', data: png,
        pixelWidth: 1, pixelHeight: 1, bounds, coordinateSpace: 'window-points' }
      throw new Error(`Unexpected native method: ${method}`)
    }
    const stdin = new Writable({ write(chunk, _encoding, callback) {
      try {
        const { type, id, method, params } = JSON.parse(chunk.toString())
        if (type === 'cancel' && blocked?.id === id) {
          events.push('native-cancelled')
          blocked.control.cancelled.resolve()
          if (!blocked.control.waitForCancellation) blocked.finish({ code: 'NATIVE_CANCELLED', message: 'Fixture input cancelled.' })
        } else if (type === 'cancel' && id === heldCallId) {
          heldCallId = undefined
          events.push('native-cancelled')
          stdout.write(JSON.stringify({ id, error: { code: 'NATIVE_CANCELLED', message: 'Fixture click cancelled.' } }) + '\n')
        } else if (type === 'cancel') {
          // A reply can settle immediately before the caller's cancellation reaches the helper.
        } else {
          calls.push({ id, method, params })
          if (method === 'toggleMouse' && params.direction === 'down' && heldIndex(params, 'mouse', params.mouseButton) >= 0) {
            stdout.write(JSON.stringify({ id, error: { code: 'INPUT_BUSY',
              message: 'A mouse button is held; release it before dispatching a conflicting gesture' } }) + '\n')
          } else if (controlled?.method === method) {
            const control = controlled
            controlled = undefined
            const result = control.afterDispatch ? dispatch(method, params) : undefined
            const finish = error => {
              if (!blocked) return
              blocked = undefined
              const response = error ? { id, error } : { id, result: result ?? dispatch(method, params) }
              stdout.write(JSON.stringify(response) + '\n')
            }
            blocked = { id, control, finish }
            control.reply = finish
            control.disconnect = () => { stdout.end() }
            control.entered.resolve()
          } else if (method === 'click' && nextHeldClick !== undefined) {
            heldCallId = id
            const started = nextHeldClick
            nextHeldClick = undefined
            started.resolve()
          } else {
            const result = dispatch(method, params)
            stdout.write(JSON.stringify({ id, result }) + '\n')
          }
        }
        callback()
      } catch (error) { callback(error) }
    } })
    const done = Promise.all([finished(stdin, { cleanup: true }), finished(stdout, { cleanup: true })])
      .then(() => { state.closedChannels++ })
    let closed = false
    return { stdin, stdout, done,
      close() {
        if (closed) return
        closed = true
        events.push('native-close')
        for (let index = held.length - 1; index >= 0; index--) if (held[index].connection === connection) held.splice(index, 1)
        stdin.end()
        stdout.end()
      },
      waitForClose: () => done,
    }
  }
  return { createChannel, calls, events, state, held,
    controlNext(method, { afterDispatch = false, waitForCancellation = false } = {}) {
      if (controlled) throw new Error('Another request is already controlled')
      const entered = Promise.withResolvers(), cancelled = Promise.withResolvers()
      const control = { method, afterDispatch, waitForCancellation, entered, cancelled,
        reply: () => { throw new Error('Request has not arrived') }, disconnect: () => { throw new Error('Request has not arrived') } }
      controlled = control
      return { entered: entered.promise, cancelled: cancelled.promise,
        reply: error => control.reply(error), disconnect: () => control.disconnect() }
    },
    holdNextClick() {
      if (nextHeldClick !== undefined) throw new Error('A fixture click is already held')
      nextHeldClick = Promise.withResolvers()
      return nextHeldClick.promise
    },
  }
}
