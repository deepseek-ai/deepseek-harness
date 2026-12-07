/**
 * Load one retained Host CPU capture into the packaged Performance panel.
 * A Console capture link names the capture with the `dshProfile` parameter; the embedded frontend receives the
 * capture id from the bottom panel that owns its frame. Imports resolve against the frontend sources at build time.
 */
const OPEN_CAPTURE = 'dsh-inspector:open-capture'
const chinese = globalThis.navigator.language.toLowerCase().startsWith('zh')
const copy = chinese
  ? { unavailable: '这个卡顿采样已不可用，Inspector 重启后会清空保留的采样', failed: '无法在 Performance 面板中打开这个卡顿采样' }
  : { unavailable: 'This capture is no longer available. Restarting Inspector clears retained captures.', failed: 'Could not open this capture in the Performance panel.' }

let notice
const announce = (text) => {
  notice?.remove()
  notice = document.createElement('div')
  notice.setAttribute('role', 'alert')
  notice.textContent = text
  notice.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;'
    + 'max-width:min(480px,calc(100vw - 24px));padding:8px 12px;border-radius:6px;font:13px/1.4 system-ui,sans-serif;'
    + 'color:#fff;background:rgba(32,33,36,.92);box-shadow:0 2px 8px rgba(0,0,0,.3);cursor:pointer'
  notice.addEventListener('click', () => { notice?.remove() })
  document.body.append(notice)
  globalThis.setTimeout(() => { notice?.remove() }, 8000)
}

const show = async (url) => {
  const [ui, timeline] = await Promise.all([
    import('./ui/legacy/legacy.js'),
    import('./panels/timeline/timeline.js'),
  ])
  await ui.ViewManager.ViewManager.instance().showView('timeline')
  await timeline.TimelinePanel.TimelinePanel.instance().loadFromURL(url)
}

let generation = 0
const open = async (url) => {
  const current = ++generation
  notice?.remove()
  const answer = await fetch(url, { method: 'HEAD', credentials: 'same-origin' }).catch(() => undefined)
  if (current !== generation) return
  if (answer?.status === 404) {
    announce(copy.unavailable)
    return
  }
  // A refused or invalid request does not change on retry; only an unreachable Worker (502) may recover.
  if (answer !== undefined && !answer.ok && answer.status !== 502) {
    announce(copy.failed)
    return
  }
  // The shell boots asynchronously and the panel rejects a load until its view exists; retry within a bounded window.
  for (let attempt = 1; ; attempt += 1) {
    try {
      await show(url)
      return
    } catch (error) {
      if (current !== generation) return
      if (attempt >= 40) {
        console.error('Inspector could not open the CPU profile in Performance', error)
        announce(copy.failed)
        return
      }
      await new Promise((resolve) => { globalThis.setTimeout(resolve, 250) })
    }
  }
}

// Only this Inspector's own retained captures load here; any other URL keeps DevTools' default empty viewer.
const capturePath = /\/inspector\/stall-profiles\/[1-9][0-9]*\.cpuprofile$/
const ownCapture = (value) => {
  try {
    const url = new URL(value, globalThis.location.href)
    return url.origin === globalThis.location.origin && capturePath.test(url.pathname) ? url.href : undefined
  } catch {
    // An unparseable parameter names no capture.
    return undefined
  }
}

const profile = new URLSearchParams(globalThis.location.search).get('dshProfile')
if (profile !== null) {
  const url = ownCapture(profile)
  if (url !== undefined) void open(url)
}
globalThis.addEventListener('message', (event) => {
  if (event.source !== globalThis.parent || globalThis.parent === globalThis || event.origin !== globalThis.location.origin) return
  const message = event.data
  if (typeof message !== 'object' || message === null || message.type !== OPEN_CAPTURE
    || typeof message.captureId !== 'string' || !/^[1-9][0-9]*$/.test(message.captureId)
    || !Number.isSafeInteger(message.capturedAt) || message.capturedAt < 0) return
  // The capture time makes a restarted Worker that reused this id answer 404 instead of another profile.
  void open(new URL(`../stall-profiles/${message.captureId}.cpuprofile?at=${String(message.capturedAt)}`, globalThis.location.href).href)
})
