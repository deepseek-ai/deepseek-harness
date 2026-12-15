#!/usr/bin/env node
/** Deterministic shared native substitute; this fixture never reads or controls the desktop. */
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const argument = name => args[args.indexOf(name) + 1]
const runtimeKey = argument('--runtime-key')
const runtimeDirectory = argument('--runtime-directory')
if (!runtimeKey || !runtimeDirectory) throw new Error('Shared fixture needs its runtime identity and directory')
const socketPath = join(runtimeDirectory, `${runtimeKey}.sock`)

if (args.includes('--ensure-shared')) {
  const socket = createConnection(join(runtimeDirectory, `${runtimeKey}.fixture.sock`))
  const timer = setTimeout(() => socket.destroy(new Error('Fixture host startup timed out')), Number(argument('--startup-timeout-ms')))
  socket.once('error', error => { process.stderr.write(error.message); process.exitCode = 1 })
  socket.once('connect', () => socket.write(argument('--startup-timeout-ms') + '\n'))
  const input = createInterface({ input: socket })
  input.once('line', line => {
    clearTimeout(timer)
    if (line !== 'ready') { process.stderr.write(line); process.exitCode = 1 }
    else process.stdout.write(JSON.stringify({ type: 'ready', runtimeKey }) + '\n')
    socket.end()
  })
  socket.once('close', () => { clearTimeout(timer) })
} else {
  serve()
}

function serve() {
  mkdirSync(runtimeDirectory, { recursive: true, mode: 0o700 })
  const observe = existsSync(new URL('./observe-helper', import.meta.url))
  const record = (event, data = {}) => {
    if (observe) appendFileSync(new URL('./helper-events.jsonl', import.meta.url), JSON.stringify({ event, pid: process.pid, ...data }) + '\n')
  }
  const instanceId = randomUUID()
  const sockets = new Set()
  const application = { saves: 0, count: 0, value: '', visualCount: 0, panelVisibility: 'closed', panelCount: 0, hovering: false, frontPid: 42, frontWindowId: '99' }
  const captureBroker = { pendingCapture: false }
  let started = false
  let hadClient = false
  let stalledSave
  let connection = 0
  const startupDeadline = setTimeout(() => process.exit(1), Number(argument('--startup-timeout-ms')))
  const server = createServer({ allowHalfOpen: true }, socket => {
    sockets.add(socket)
    // The unacknowledged save keeps its socket half-open until the Agent reconnects.
    stalledSave?.end()
    stalledSave = undefined
    let connected = false
    const connectionId = ++connection
    const input = createInterface({ input: socket })
    const scopedRecord = (event, data = {}) => record(event, { connection: connectionId, ...data })
    const call = createApplicationState(socket, scopedRecord, application, captureBroker, connectionId)
    input.on('line', line => {
      const request = JSON.parse(line)
      if (!connected) {
        if (request.type !== 'hello' || request.protocol !== 1 || request.runtimeKey !== runtimeKey) {
          socket.destroy()
          return
        }
        connected = true
        hadClient = true
        clearTimeout(startupDeadline)
        scopedRecord('connect')
        socket.write(JSON.stringify({ type: 'ready', protocol: 1, runtimeKey, pid: process.pid, instanceId }) + '\n')
        return
      }
      if (request.type === 'cancel') {
        if (typeof request.id !== 'string' || Object.keys(request).length !== 2) socket.destroy()
        return
      }
      let response
      try {
        const result = call(request.id, request.method, request.params)
        if (result === undefined) {
          if (request.method === 'invoke') stalledSave = socket
          return
        }
        response = { id: request.id, result }
      } catch (error) {
        response = { id: request.id, error: { code: error.code ?? 'FIXTURE_ERROR', message: error.message } }
      }
      socket.write(JSON.stringify(response) + '\n')
    })
    const release = () => {
      if (!sockets.delete(socket)) return
      if (connected) scopedRecord('disconnect')
      if (sockets.size === 0 && hadClient) process.exit(0)
      socket.end()
    }
    socket.once('end', () => { if (socket !== stalledSave) release() })
    socket.once('close', release)
    socket.on('error', () => socket.destroy())
  })
  server.once('error', error => {
    if (error.code !== 'EADDRINUSE') process.exit(1)
    process.send({ ready: true }, () => process.exit(0))
  })
  server.listen({ path: socketPath }, () => {
    started = true
    record('start')
    process.send?.({ ready: true })
  })
  process.once('SIGTERM', () => process.exit(0))
  process.once('exit', () => {
    if (!started) return
    record('exit')
    try { unlinkSync(socketPath) } catch (error) { if (error.code !== 'ENOENT') throw error }
  })
}

function createApplicationState(socket, record, application, captureBroker, connectionId) {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC'
  const scope = connectionId === 1 ? 'fixture' : `fixture-${connectionId}`
  const app = { appHandle: `${scope}-app`, pid: 9, name: 'Fixture', bundleId: 'test.fixture', running: true }
  const identity = '/Applications/Fixture.app'
  const bounds = { x: 40, y: 60, width: 320, height: 200 }
  const window = { windowId: '7', appName: 'Fixture', title: 'CUA fixture', bounds, isOnScreen: true, onCurrentSpace: true }
  const axlessWindow = { ...window, windowId: '8', title: 'AXless canvas' }
  const transformedWindow = { ...window, windowId: '9', title: 'Transformed window', bounds: { x: 16, y: 512, width: 131, height: 145 } }
  const panel = { ...window, windowId: '10', title: 'Floating panel', bounds: { x: 100, y: 120, width: 240, height: 140 } }
  const windows = () => {
    const appWindows = [window, axlessWindow, transformedWindow]
    if (application.panelVisibility === 'hidden') appWindows.push({ ...panel, isOnScreen: false, cacheOnly: true })
    else if (application.panelVisibility !== 'closed') appWindows.push(panel)
    return appWindows
  }
  const screenshotConfig = new URL('./fixture-screenshot.json', import.meta.url)
  const customScreenshot = existsSync(screenshotConfig) ? JSON.parse(readFileSync(screenshotConfig, 'utf8')) : undefined
  const activityFile = new URL('./fixture-activity.json', import.meta.url)
  const activity = existsSync(activityFile) ? JSON.parse(readFileSync(activityFile, 'utf8')) : undefined
  const pendingActivity = new Set(activity ?? [])
  const snapshots = new Map()
  const heldInputs = new Map()
  const observedWindows = new Set()
  let acquired = false
  let saveDialog = false
  let generation = 0
  let observationChanged = false
  let partialObservation = false
  let communicationFailure = false
  let malformedScreenshot = false
  let incompleteInputTargets = false
  function refuse(code, message) { throw Object.assign(new Error(message), { code }) }
  function call(requestId, method, params) {
    record('call', { requestId, method, params })
    if (method === 'invoke' && params.elementId === '35') application.saves++
    if (method === 'getHeldInputs') return [...heldInputs.values()]
    if (method === 'releaseHeldInputs') {
      const released = [...heldInputs.values()].reverse()
      heldInputs.clear()
      return released
    }
    if (method === 'applicationIcons') return Object.fromEntries(params.paths.map(path => [path, `data:image/png;base64,${png}`]))
    if (method === 'openPermissionSettings') return { opened: true }
    if (method === 'permissionStatus' || method === 'requestPermission') {
      const state = JSON.parse(readFileSync(new URL('./permissions.json', import.meta.url), 'utf8'))
      return { platform: 'darwin', ...state, helper: { pid: process.pid }, parent: { pid: process.ppid } }
    }
    if (method === 'getCapabilities') return { sessionLocked: false, permissions: { accessibility: true, screenRecording: true } }
    if (method === 'listApps') return [{ pid: app.pid, name: app.name, bundleId: app.bundleId, isRunning: true, identity }]
    if (method === 'findApps') return [{ id: app.bundleId, displayName: app.name, identity, isRunning: true, pid: app.pid }]
    if (method === 'getApp') {
      if (params.selector === 'Denied Fixture' || params.selector === 'Revocable Fixture') {
        const denied = params.selector === 'Denied Fixture'
        return { appHandle: denied ? 'denied-app' : 'revoked-app', name: params.selector, running: true,
          authorization: { id: (denied ? 'b' : 'c').repeat(64), name: params.selector,
            executablePath: denied ? '/fixture/denied' : '/fixture/revocable' } }
      }
      saveDialog = params.selector === 'Save Fixture'
      if (!saveDialog && !['Fixture', 'test.fixture', '9', identity].includes(params.selector)) refuse('APP_NOT_FOUND', 'Select the running Fixture application')
      acquired = true
      return { ...app, applicationIcon: `data:image/png;base64,${png}`, authorization: {"id": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "name": "Fixture", "executablePath": "/fixture/app"} }
    }
    if (!acquired || params.appHandle !== app.appHandle) refuse('APP_NOT_FOUND', 'Acquire an application in this helper first')
    if (saveDialog && method === 'invoke' && params.elementId === '35' && params.snapshotId === snapshots.get(window.windowId)?.snapshotId) {
      return
    }
    if (method === 'show') return { dispatched: false, windowId: params.windowId ?? window.windowId, foregroundChanged: false }
    if (method === 'activate') {
      const before = { frontPid: application.frontPid, focusedWindowId: window.windowId, frontWindowId: application.frontWindowId, frontWindowPid: application.frontPid }
      const activationRequested = application.frontPid !== app.pid
      if (activationRequested) {
        application.frontPid = app.pid
        application.frontWindowId = window.windowId
      }
      const after = { frontPid: application.frontPid, focusedWindowId: window.windowId, frontWindowId: application.frontWindowId, frontWindowPid: application.frontPid }
      return { dispatched: activationRequested, foregroundChanged: before.frontPid !== after.frontPid || before.frontWindowId !== after.frontWindowId, foreground: {
        requestId, targetPid: app.pid, before, after, activationRequested,
      } }
    }
    if (method === 'listWindows') return windows()
    if (params.windowId !== undefined && !windows().some(window => window.windowId === params.windowId)) refuse('WINDOW_UNAVAILABLE', 'Window is closed or belongs to another application')
    const writableFailureFile = new URL('./fixture-ax-writability-failure', import.meta.url)
    const writableFailure = existsSync(writableFailureFile) ? readFileSync(writableFailureFile, 'utf8') : undefined
    if (method === 'getState') {
      snapshots.delete(params.windowId ?? null)
      if (params.windowId === undefined) observedWindows.clear()
      else observedWindows.delete(params.windowId)
      if (existsSync(new URL('./fixture-ax-failure', import.meta.url))) refuse('NATIVE_ERROR', 'Fixture accessibility read failed')
      if (observationChanged) {
        observationChanged = false
        refuse('AX_OBSERVATION_UNAVAILABLE', 'Accessibility observation failed: Accessibility read AXRole failed with error -25202. Read fresh state or use a screenshot; do not repeat input automatically')
      }
      if (communicationFailure) {
        communicationFailure = false
        refuse('AX_OBSERVATION_UNAVAILABLE', 'Accessibility observation failed: Accessibility read AXChildren failed with error -25204. Read fresh state or use a screenshot; do not repeat input automatically')
      }
      for (const id of params.windowId === undefined ? windows().map(window => window.windowId) : [params.windowId]) observedWindows.add(id)
      generation++
      const axless = params.windowId === '8'
      const snapshotId = `${scope}-snapshot-${generation}`
      snapshots.set(params.windowId ?? null, { snapshotId, windowId: params.windowId ?? null, axless })
      if (saveDialog) return { appHandle: app.appHandle, windowId: window.windowId, snapshotId,
        tree: `- [35] AXButton "Save PDF"\n- AXStaticText "Save requests: ${application.saves}"`,
        windows: [window], truncated: false }
      if (partialObservation) {
        partialObservation = false
        const appScope = params.windowId === undefined
        return { appHandle: app.appHandle, windowId: params.windowId ?? null, snapshotId,
          tree: appScope
            ? 'AX scope=application offsets=UTF-16\n[One child could not be read.]\n- AXWindow "Fixture"\n  - [0] AXButton "Increment"'
            : 'AX scope=window offsets=UTF-16\n- AXWindow "Fixture"\n  - [0] AXButton "Increment"\n  [One child could not be read.]\n  - AXStaticText "Readable sibling"',
          elements: [{ elementId: '0', role: 'AXButton', title: 'Increment', value: null, description: null,
            identifier: null, bounds: [60, 80, 100, 20], actions: ['AXPress'], enabled: true }],
          focusedWindowId: appScope ? null : window.windowId,
          windows: windows(), truncated: false, hasUnreadableElements: true }
      }
      if (params.windowId === panel.windowId && application.panelVisibility !== 'closed') return {
        appHandle: app.appHandle, windowId: panel.windowId, snapshotId, focusedWindowId: window.windowId,
        tree: `AX scope=window offsets=UTF-16\n- AXWindow "Floating panel"\n  [One child could not be read.]\n  - AXStaticText "Floating count: ${application.panelCount}"`,
        elements: [], windows: windows(), truncated: false, hasUnreadableElements: true,
      }
      if (axless) return { appHandle: app.appHandle, windowId: '8', snapshotId,
        tree: '', elements: [], windows: windows(), truncated: false }
      if (params.maxElements === 1) return { appHandle: app.appHandle, windowId: params.windowId ?? null, snapshotId,
        tree: `AX scope=${params.windowId === undefined ? 'application' : 'window'} offsets=UTF-16\n- [0] AXButton "Increment"\nAccessibility tree truncated (maxElements=1).`,
        elements: [], windows: windows(), truncated: true }
      return { appHandle: app.appHandle, windowId: params.windowId ?? null,
        snapshotId: `${scope}-snapshot-${generation}`, tree: `AX scope=${params.windowId === undefined ? 'application' : 'window'} offsets=UTF-16${params.details ? ' bounds=global-points' : ''}\n- [0] AXButton "Increment"${params.details ? ' id="increment" actions=["AXPress"] bounds=[60,80,100,20]' : ''}\n- [1] AXTextField valueWritable=${writableFailure === 'AXValue' ? 'unknown' : 'true'} selectionWritable=${writableFailure === 'AXSelectedTextRange' ? 'unknown' : 'true'} value=${JSON.stringify(application.value)} placeholder="Fixture text"\n- AXStaticText "Count: ${application.count}"${application.hovering ? '\n- AXStaticText "Hover information"' : ''}\n- [2] AXMenuBarItem "File"${params.includeMenus ? '\n  - [3] AXMenuItem "Fixture command"' : '\nMenu contents omitted; request includeMenus=true to expand.'}`,
        elements: [{ elementId: '0', role: 'AXButton', title: 'Increment', value: null, description: null,
          identifier: null, bounds: [60, 80, 100, 20], actions: ['AXPress'], enabled: true }],
        focusedWindowId: window.windowId, windows: windows(), truncated: false }
    }
    if (params.windowId === '9' && ['screenshot', 'mouseMove', 'click', 'scroll', 'drag'].includes(method) && params.elementId === undefined) {
      refuse('WINDOW_CHANGED', 'Window display and accessibility bounds disagree. Read fresh state; if unchanged, use AX actions or explicitly restore the window before capture or coordinate input')
    }
    if (method === 'screenshot' && captureBroker.pendingCapture) {
      socket.write(JSON.stringify({ type: 'diagnostic', requestId, stage: 'helper.failed', elapsedMs: 1, errorCode: 'CAPTURE_BUSY' }) + '\n')
      refuse('CAPTURE_BUSY', 'A previous system capture is still pending; other native operations remain available')
    }
    if (method === 'screenshot' && malformedScreenshot) {
      socket.write(JSON.stringify({ type: 'diagnostic', requestId, stage: 'capture-image.begin', elapsedMs: 1 }) + '\ninvalid screenshot response\n')
      return
    }
    if (method === 'screenshot') {
      observedWindows.add(params.windowId)
      if (customScreenshot) {
        return { pixelWidth: customScreenshot.pixelWidth, pixelHeight: customScreenshot.pixelHeight, bounds: customScreenshot.bounds,
          windowId: params.windowId, mimeType: 'image/png', coordinateSpace: 'window-points',
          data: readFileSync(new URL(customScreenshot.file, import.meta.url)).toString('base64') }
      }
      return { windowId: params.windowId, mimeType: 'image/png', data: png, pixelWidth: 1, pixelHeight: 1,
        bounds: params.windowId === panel.windowId ? panel.bounds : bounds, coordinateSpace: 'window-points' }
    }
    if (['click', 'mouseMove', 'scroll', 'drag'].includes(method) && params.elementId === undefined
      && !observedWindows.has(params.windowId)) refuse('STALE_SNAPSHOT', 'Window has no observation; read getAccessibilityTree or take a screenshot before coordinate input')
    if ((method === 'setValue' && writableFailure === 'AXValue') || (method === 'selectText' && writableFailure === 'AXSelectedTextRange')) {
      refuse('NATIVE_ERROR', `Accessibility read writability of ${writableFailure} failed with error -25200`)
    }
    if (method === 'click' || method === 'setValue' || method === 'mouseMove') {
      const observed = params.snapshotId === undefined && params.elementId === undefined
        ? snapshots.get(params.windowId) ?? snapshots.get(null)
        : [...snapshots.values()].find(snapshot => snapshot.snapshotId === params.snapshotId)
      if (!observed && (params.snapshotId !== undefined || params.elementId !== undefined)) refuse('STALE_SNAPSHOT', 'Read fresh state before acting')
      if (params.windowId !== undefined && observed?.windowId != null && observed.windowId !== params.windowId) refuse('STALE_SNAPSHOT', `Snapshot belongs to window ${observed.windowId}; read getAccessibilityTree on window ${params.windowId}`)
      if (observed?.axless && params.elementId !== undefined) refuse('INVALID_ARGUMENT', 'Element id is absent from the selected snapshot')
      let systemPointerMoved = false
      if (method === 'mouseMove') {
        const alternate = params.elementId === '0' || (params.x >= 20 && params.x <= 40)
        systemPointerMoved = params.useSystemInput === true
        if (!systemPointerMoved && !alternate && !application.hovering) {
          const outcome = 'No input was sent and the pointer did not move.'
          refuse('HOVER_UNAVAILABLE', params.elementId !== undefined
            ? `No enabled element at this target or in its ancestors offers both AXShowAlternateUI and AXShowDefaultUI. ${outcome} Use click on an available control or performAction with an action from listActions.`
            : `Accessibility has no element at this point in window ${params.windowId}, or the point is outside every window of the app on the current Space. ${outcome} If window ${params.windowId} is on another Space, use a window on the current Space or ask the user to switch to the Space of window ${params.windowId}; otherwise use mouseMove with an elementId of an available control, or use click or drag.`)
        }
        application.hovering = !systemPointerMoved && alternate
      }
      else if (method === 'click' && params.windowId === panel.windowId) application.panelCount++
      else if (method === 'click' && params.windowId === '8') application.visualCount++
      else if (method === 'click') application.count++
      else application.value = params.value
      record('state', { count: application.count, value: application.value, visualCount: application.visualCount })
      if (method === 'mouseMove') {
        return { dispatched: true, hoverRoute: systemPointerMoved ? 'system-pointer' : 'accessibility', systemPointerMoved }
      }
      return { dispatched: true }
    }
    if (method === 'pressKey' && params.key === 'Return') observationChanged = true
    if (method === 'pressKey' && params.key === 'F4') partialObservation = true
    if (method === 'pressKey' && params.key === 'F3') communicationFailure = true
    // Fixture-only keys simulate a pending system callback and its eventual completion.
    if (method === 'pressKey' && params.key === 'F6') incompleteInputTargets = true
    if (incompleteInputTargets && method === 'typeText') refuse('PANEL_NOT_READY', 'File panel recipient discovery is incomplete. No input was dispatched. Read fresh state before retrying.')
    if (method === 'pressKey' && params.key === 'F8') application.panelVisibility = 'visible'
    if (method === 'pressKey' && params.key === 'F7' && application.panelVisibility !== 'closed') application.panelVisibility = 'hidden'
    if (method === 'pressKey' && params.key === 'F11') captureBroker.pendingCapture = true
    if (method === 'pressKey' && params.key === 'F10') captureBroker.pendingCapture = false
    if (method === 'pressKey' && params.key === 'F12') malformedScreenshot = true
    if (method === 'pressKey' && params.key === 'F9') { application.frontPid = 42; application.frontWindowId = '99' }
    if (method === 'paste') {
      if (incompleteInputTargets) refuse('UNSUPPORTED', 'Paste menu discovery is incomplete. No input was dispatched. Read fresh state before retrying.')
      if (application.frontPid !== app.pid) refuse('PASTE_NOT_CONSUMED', 'Paste command was dispatched, but clipboard data was not requested within the read deadline. Bring the target app to the foreground and focus its text input. Inspect the contents before deciding whether to retry; a delayed paste may still run.')
      application.value += params.text
      return { dispatched: true }
    }
    const busyInput = new URL('./fixture-system-input-busy', import.meta.url)
    if (method === 'pressKey' && params.useSystemInput && existsSync(busyInput)) {
      unlinkSync(busyInput)
      refuse('USER_ACTIVE', 'Recent user input on this Mac. pressKey was not performed.')
    }
    if (method === 'sendKeyEvent' || method === 'toggleMouse') {
      let input
      if (method === 'sendKeyEvent') {
        input = { kind: 'key', key: params.key, appHandle: params.appHandle, mode: params.useSystemInput ? 'system' : 'application' }
      }
      else {
        input = { kind: 'mouse', button: params.mouseButton, appHandle: params.appHandle,
          windowId: params.windowId, mode: params.useSystemInput ? 'system' : 'window' }
      }
      const id = JSON.stringify([params.appHandle, params.windowId, method, params.key ?? params.mouseButton])
      if (params.direction === 'down') heldInputs.set(id, input)
      else if (!heldInputs.delete(id)) refuse('INVALID_ARGUMENT', 'Input was not held by this connection')
      return { dispatched: true }
    }
    if (method === 'typeText') application.value += params.text
    else if (!['pressKey', 'scroll', 'drag'].includes(method)) refuse('UNSUPPORTED_OPERATION', method)
    return { dispatched: true }
  }
  return (requestId, method, params) => {
    if (method === 'takeWindowActivity') {
      const rows = [...pendingActivity].filter(row => observedWindows.has(row.windowId))
      for (const row of rows) pendingActivity.delete(row)
      return rows.map(row => ({ appHandle: 'fixture-app', ...row }))
    }
    const result = call(requestId, method, params)
    return result && params.windowId && (method === 'getState' || method === 'screenshot')
      ? { ...result, activityObservedAt: '1' } : result
  }
}
