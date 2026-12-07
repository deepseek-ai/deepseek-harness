/** Read-only discovery and exclusive local preservation of retained Inspector CPU profiles. */
import { get } from 'node:http'
import { open, unlink } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import WebSocket from 'ws'

const DISCOVERY_BYTES = 1024 * 1024
const PROFILE_BYTES = 64 * 1024 * 1024
const TIMEOUT_MS = 5000
const positiveId = /^[1-9][0-9]*$/

function endpoint(value) {
  if (typeof value !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]*\/?$/.test(value)) {
    throw new Error('Endpoint must be the Worker origin http://127.0.0.1:<port>.')
  }
  return new URL(value)
}

function json(bytes) {
  try { return JSON.parse(bytes.toString('utf8')) }
  catch { throw new Error('Response is not valid JSON.') }
}

function download(url, maximum) {
  return new Promise((resolve, reject) => {
    const request = get(url, { agent: false }, response => {
      if (response.statusCode !== 200) {
        response.resume()
        request.destroy(new Error(response.statusCode === 404
          ? 'Capture is not retained; list again.'
          : 'Expected HTTP 200; redirects are not allowed.'))
        return
      }
      let size = 0
      const chunks = []
      response.on('data', chunk => {
        size += chunk.length
        if (size > maximum) request.destroy(new Error('Response exceeds the byte limit.'))
        else chunks.push(chunk)
      })
      response.on('end', () => resolve(Buffer.concat(chunks)))
      response.on('error', () => reject(new Error('HTTP response was interrupted.')))
      if (Number(response.headers['content-length']) > maximum) {
        request.destroy(new Error('Response exceeds the byte limit.'))
      }
    })
    const timer = setTimeout(() => request.destroy(new Error('Request timed out.')), TIMEOUT_MS)
    request.on('error', reject)
    request.on('close', () => clearTimeout(timer))
  })
}

// Announcements link to the raw capture on the Worker before a browser Client connects, and afterwards to the
// Host's DevTools timeline entry, whose `dshProfile` names the Host-served copy. Both forms yield the capture id;
// the helper always reads the capture from the Worker origin, which needs no Web login.
function captureId(link, origin) {
  const url = new URL(link)
  const raw = /^\/stall-profiles\/([1-9][0-9]*)\.cpuprofile$/.exec(url.pathname)?.[1]
  if (raw !== undefined) return url.origin === origin && url.hash === '' && capturedAtOnly(url) ? raw : undefined
  if (!url.pathname.endsWith('/inspector/devtools/devtools_app.html') || url.searchParams.get('panel') !== 'timeline') return
  const profile = new URL(url.searchParams.get('dshProfile') ?? '')
  if (profile.origin !== url.origin || !capturedAtOnly(profile)) return
  return /\/inspector\/stall-profiles\/([1-9][0-9]*)\.cpuprofile$/.exec(profile.pathname)?.[1]
}

function atOf(link) {
  const url = new URL(link)
  const at = url.searchParams.get('at') ?? new URL(url.searchParams.get('dshProfile') ?? link).searchParams.get('at')
  return at ?? ''
}

// Capture links carry only the capture time, which binds them to one Worker's capture.
function capturedAtOnly(url) {
  const keys = [...url.searchParams.keys()]
  return keys.length === 0 || (keys.length === 1 && /^(?:0|[1-9][0-9]*)$/.test(url.searchParams.get('at') ?? ''))
}

function capture(entry, origin) {
  if (entry?.source !== 'other' || entry.level !== 'warning' || typeof entry.text !== 'string'
    || !Number.isFinite(entry.timestamp) || entry.timestamp < 0) return
  const match = /^Main thread stall [^\r\n]*; open the CPU profile: (https?:\/\/\S+)$/.exec(entry.text)
  if (!match) return
  try {
    const id = captureId(match[1], origin)
    if (!id) return
    const at = atOf(match[1])
    return { id, capturedAt: entry.timestamp, profileUrl: `${origin}/stall-profiles/${id}.cpuprofile${at === '' ? '' : `?at=${at}`}` }
  } catch { return }
}

async function list(base, limit) {
  const targets = json(await download(new URL('/json/list', base), DISCOVERY_BYTES))
  if (!Array.isArray(targets)) throw new Error('Discovery must return a target array.')
  const target = targets.find(value => value?.type === 'page')
  if (typeof target?.webSocketDebuggerUrl !== 'string') throw new Error('No page target was discovered.')
  const socketUrl = new URL(target.webSocketDebuggerUrl)
  if (socketUrl.protocol !== 'ws:' || socketUrl.host !== base.host || socketUrl.username || socketUrl.password
    || socketUrl.search || socketUrl.hash || !/^\/devtools\/page\/[^/]+$/.test(socketUrl.pathname)) {
    throw new Error('Discovered WebSocket must use the same loopback authority and a page target path.')
  }
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(socketUrl, { maxPayload: DISCOVERY_BYTES, followRedirects: false })
    const records = new Map()
    let bytes = 0
    let enabled = false
    let done = false
    let failure
    const finish = error => {
      if (done) return
      done = true
      failure = error
      clearTimeout(timer)
      socket.terminate()
    }
    const timer = setTimeout(() => finish(new Error('Capture discovery timed out.')), TIMEOUT_MS)
    socket.on('error', () => finish(new Error('WebSocket discovery failed.')))
    socket.on('close', () => {
      clearTimeout(timer)
      if (!done || failure) reject(failure ?? new Error('WebSocket closed before the replay barrier.'))
      else resolve([...records.values()].sort((a, b) => b.capturedAt - a.capturedAt
        || (BigInt(a.id) > BigInt(b.id) ? -1 : 1)).slice(0, limit))
    })
    socket.on('open', () => socket.send(JSON.stringify({ id: 1, method: 'Log.enable' })))
    socket.on('message', data => {
      if (done) return
      bytes += data.length
      if (bytes > DISCOVERY_BYTES) return finish(new Error('Discovery replay exceeds the byte limit.'))
      try {
        const message = json(data)
        if (message.id === 1 && !enabled) {
          if (message.error || !message.result) throw new Error('Log.enable failed.')
          enabled = true
          socket.send(JSON.stringify({ id: 2, method: 'Page.getFrameTree' }))
        } else if (message.id === 2 && enabled) {
          if (message.error || !message.result) throw new Error('Replay barrier failed.')
          finish()
        } else if (enabled && message.method === 'Log.entryAdded') {
          const record = capture(message.params?.entry, base.origin)
          if (record) records.set(record.id, record)
        }
      } catch { finish(new Error('Invalid discovery response.')) }
    })
  })
}

function validateProfile(profile) {
  if (!profile || !Array.isArray(profile.nodes) || profile.nodes.length === 0
    || !Number.isFinite(profile.startTime) || !Number.isFinite(profile.endTime) || profile.endTime < profile.startTime
    || !profile.nodes.every(node => Number.isSafeInteger(node?.id) && node.id > 0
      && typeof node.callFrame?.functionName === 'string' && typeof node.callFrame.scriptId === 'string'
      && typeof node.callFrame.url === 'string' && Number.isInteger(node.callFrame.lineNumber)
      && Number.isInteger(node.callFrame.columnNumber))
    || (profile.samples !== undefined && (!Array.isArray(profile.samples)
      || !profile.samples.every(id => Number.isSafeInteger(id) && id > 0)))
    || (profile.timeDeltas !== undefined && (!Array.isArray(profile.timeDeltas)
      || !profile.timeDeltas.every(Number.isFinite)))) {
    throw new Error('Response is not a CPU profile (nodes, startTime, endTime, optional samples/timeDeltas).')
  }
}

async function save(base, id, file, capturedAt) {
  if (!positiveId.test(id ?? '') || !file || !isAbsolute(file)
    || (capturedAt !== undefined && !/^(?:0|[1-9][0-9]*)$/.test(capturedAt))) {
    throw new Error('Save requires a canonical positive capture id, an absolute output file, and an optional integer capture time.')
  }
  // The capture time makes a restarted Worker that reused this id answer 404 instead of another capture.
  const url = new URL(`/stall-profiles/${id}.cpuprofile`, base)
  if (capturedAt !== undefined) url.searchParams.set('at', capturedAt)
  const bytes = await download(url, PROFILE_BYTES)
  validateProfile(json(bytes))
  const handle = await open(file, 'wx', 0o600)
  try { await handle.writeFile(bytes) }
  catch (error) {
    await handle.close()
    await unlink(file)
    throw error
  }
  await handle.close()
  return { id, file, bytes: bytes.length }
}

try {
  const [command, address, value, file, capturedAt, ...extra] = process.argv.slice(2)
  if (extra.length || (command !== 'list' && command !== 'save') || (command === 'list' && file !== undefined)) {
    throw new Error('Usage: node captures.mjs list <endpoint> [limit] | save <endpoint> <id> <absolute-output-file> [capturedAt]')
  }
  const base = endpoint(address)
  let result
  if (command === 'list') {
    const limit = value === undefined ? 10 : Number(value)
    if ((value !== undefined && !positiveId.test(value)) || !Number.isInteger(limit) || limit < 1 || limit > 20) {
      throw new Error('List limit must be an integer from 1 to 20.')
    }
    result = await list(base, limit)
  } else result = await save(base, value, file, capturedAt)
  process.stdout.write(`${JSON.stringify(result)}\n`)
} catch (error) {
  // Diagnostics omit response bodies, console text, and filesystem paths.
  const code = error?.code
  let message = error.message
  if (code === 'EEXIST') message = 'Output already exists; refusing to overwrite.'
  else if (code) message = 'Network or filesystem operation failed.'
  process.stderr.write(`captures: ${message}\n`)
  process.exitCode = 1
}
