/** The capture helper started as a companion of the Computer Use helper, so it runs with that application's system grants. */
import { randomBytes } from 'node:crypto'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import type { CuaCompanionLauncher } from '@deepseek-ai/dsh-cua'
import type { SubprocessOutcome } from '@deepseek-ai/dsh-subprocess'
import type { HelperProcess } from './helper.ts'

/**
 * Address the companion connects to: a named pipe on Windows, a socket file in the temporary directory elsewhere.
 * @param platform Platform the Host runs on.
 * @param name Listener name unique to one start.
 * @returns The path that `listen` and the companion's connect accept on that platform.
 */
export function companionSocketPath(platform: NodeJS.Platform, name: string): string {
  return platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(tmpdir(), `${name}.sock`)
}

/**
 * Listen for the companion's connection, ask the platform helper to start the executable against that socket, and
 * expose the connection as the companion's standard streams. Ending the input ends the companion like a child of
 * Desktop; the launcher's hold on the platform helper lasts until the connection closes.
 * @param launcher Platform capability that starts the executable under its helper.
 * @param executable Absolute path of the capture helper.
 * @returns The companion as a helper process.
 */
export function startCompanion(launcher: CuaCompanionLauncher, executable: string): HelperProcess {
  const path = companionSocketPath(process.platform, `dsh-app-cast-${randomBytes(6).toString('hex')}`)
  const hold = new AbortController()
  const connection = Promise.withResolvers<Socket>()
  const outcome = Promise.withResolvers<SubprocessOutcome>()
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    // The first connection is the companion; the listener closes so no later peer can take its place.
    server.close()
    socket.on('error', () => {})
    socket.on('close', () => { hold.abort(); outcome.resolve({ exitCode: 0, signal: null }) })
    socket.pipe(stdout)
    connection.resolve(socket)
  })
  const stdout = new PassThrough()
  const stdin = new Writable({
    write: (chunk: Buffer, encoding, callback) => { connection.promise.then(socket => socket.write(chunk, encoding, callback), callback) },
    final: (callback) => { connection.promise.then((socket) => { socket.end(); callback() }, () => { callback() }) },
  })
  let pid: number | undefined
  server.on('error', (error) => { fail(error) })
  const fail = (error: unknown): void => {
    server.close()
    hold.abort()
    connection.reject(error)
    outcome.reject(error)
  }
  void connection.promise.catch(() => {})
  void outcome.promise.catch(() => {})
  server.listen(path, () => {
    launcher.launch({ executable, arguments: [], socket: path }, hold.signal).then((companion) => { pid = companion.pid }, fail)
  })
  return {
    stdin, stdout, done: outcome.promise,
    terminate: () => {
      fail(new Error('The application capture companion was terminated.'))
      void connection.promise.then((socket) => { socket.destroy() }, () => {})
      if (pid !== undefined) {
        try { process.kill(pid, 'SIGKILL') } catch (_error) { /* The companion already exited; the socket close reported it. */ }
      }
    },
    waitForExit: () => outcome.promise.then(() => true, () => true),
  }
}
