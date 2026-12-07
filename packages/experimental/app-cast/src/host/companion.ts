/** The capture helper started as a companion of the Computer Use helper, so it runs with that application's system grants. */
import { randomBytes } from 'node:crypto'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import type { CuaCompanionLauncher } from '@deepseek-ai/dsh-cua'
import type { SubprocessOutcome } from '@deepseek-ai/dsh-subprocess'
import type { HelperProcess } from './helper.ts'
import { HelperError } from './protocol.ts'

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
 * @returns The companion as a helper process.
 */
export function startCompanion(launcher: CuaCompanionLauncher): HelperProcess {
  const path = companionSocketPath(process.platform, `dsh-app-cast-${randomBytes(6).toString('hex')}`)
  const hold = new AbortController()
  const connection = Promise.withResolvers<Socket>()
  const outcome = Promise.withResolvers<SubprocessOutcome>()
  let peer: Socket | undefined
  const accepted = Promise.withResolvers<Socket>()
  const server = createServer((socket) => {
    server.close()
    peer = socket
    const disconnected = (): void => {
      // A socket closed during startup can still be followed by a native failure reply.
      void connection.promise.then(() => { hold.abort(); outcome.resolve({ exitCode: 0, signal: null }) }, () => {})
    }
    socket.once('error', disconnected)
    socket.once('close', disconnected)
    accepted.resolve(socket)
  })
  const stdout = new PassThrough()
  const stdin = new Writable({
    write: (chunk: Buffer, encoding, callback) => { connection.promise.then(socket => socket.write(chunk, encoding, callback), callback) },
    final: (callback) => { connection.promise.then((socket) => { socket.end(); callback() }, () => { callback() }) },
  })
  server.on('error', (error) => { fail(error) })
  const fail = (error: unknown): void => {
    server.close()
    hold.abort()
    peer?.destroy()
    accepted.reject(error)
    connection.reject(error)
    outcome.reject(error)
  }
  void accepted.promise.catch(() => {})
  void connection.promise.catch(() => {})
  void outcome.promise.catch(() => {})
  server.listen(path, () => {
    // Publish the streams only after the child has confirmed its protocol handshake to the launcher.
    Promise.all([accepted.promise, launcher.startCompanion('app-cast', path, hold.signal)]).then(([socket]) => {
      socket.pipe(stdout)
      connection.resolve(socket)
    }, fail)
  })
  return {
    stdin, stdout, done: outcome.promise,
    terminate: () => { fail(new HelperError('native-error', 'The application capture companion was terminated.')) },
    waitForExit: () => outcome.promise.then(() => true, () => true),
  }
}
