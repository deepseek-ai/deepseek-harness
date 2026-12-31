/**
 * Length-prefixed `node:v8` frames shared by the execution host service and its daemon, and the hash that names
 * a run's definition on both sides. A frame whose V8 serialization format version is newer than the receiver supports
 * closes the connection before decoding, naming both versions. A message whose encoding exceeds the frame limit travels
 * as `part` frames that the receiver reassembles; parts of different messages may interleave, and the messages a peer
 * sends as parts at one time fit the message limit together.
 */

import { createHash } from 'node:crypto'
import type { Readable, Writable } from 'node:stream'
import { types } from 'node:util'
import { deserialize, serialize } from 'node:v8'
import { z } from 'zod'
import { STREAM_CHUNK_BYTES, STREAM_WINDOW, StreamInbox, StreamSender, streamFault } from './byte-stream.ts'
import type { ExecHostRemoteFailure } from './types.ts'

/**
 * Identity of the execution protocol, which changes independently of the package version. `major` changes when an
 * existing message's meaning or mechanism changes or is removed, and both ends must share it; `minor` adds capabilities.
 */
export interface ExecHostProtocolVersion {
  /** Protocol generation; the two ends of one connection require an equal major, and refuse each other otherwise. */
  readonly major: number
  /** Capability generation; a release with a higher minor adds names without changing existing behavior. */
  readonly minor: number
}

/**
 * Protocol this release speaks, and the version its `auth` request names. Protocol 2.0 requires explicit creation
 * modes for `env.files` writes. A peer sends a message larger than `maxFrameBytes` as `part` frames.
 * A run names a definition its connection already holds by hash. The daemon
 * applies the sandbox policy a run carries, and a daemon answers a run, including a cancelled one, only after every
 * process the run started through `exec` has ended, and reports its canonical `home` directory in its `auth` reply.
 */
export const EXEC_HOST_PROTOCOL_VERSION: ExecHostProtocolVersion = { major: 2, minor: 0 }

/**
 * Names of the behavior the daemon of this release implements beyond protocol `major.0`, which its `auth` reply and its
 * artifact banner list. A later minor appends names and never reuses one, and a peer ignores a name it does not know.
 * Protocol 2.0 defines none.
 */
export const EXEC_HOST_CAPABILITIES: readonly string[] = []

/** Capability names this host requires of every daemon; either end refuses a handshake with a daemon that lacks one. */
export const EXEC_HOST_REQUIRED_CAPABILITIES: readonly string[] = []

/**
 * Code of a handshake whose two ends cannot work together: different protocol majors, or a daemon that lacks a
 * capability the host requires. The connection closes before either end sends a run.
 */
export const EXEC_HOST_PROTOCOL_UNSUPPORTED = 'EXEC_HOST_PROTOCOL_UNSUPPORTED'

/**
 * Code of a daemon this transport will not replace by itself: a different protocol major, or a newer daemon that lacks a
 * required capability. A person decides which side to upgrade.
 */
export const EXEC_HOST_DAEMON_UPGRADE_REQUIRED = 'EXEC_HOST_DAEMON_UPGRADE_REQUIRED'

/** What a daemon reports about itself: the facts a refusal names, beside the version its artifact banner carries. */
export interface ExecHostDaemonIdentity {
  /** Version of the package whose artifact the daemon runs. */
  readonly version: string
  /** The daemon's Node.js version. */
  readonly node: string
  /** The daemon machine's `process.platform`. */
  readonly platform: string
  /** Absolute path of the artifact the daemon was started from. */
  readonly path: string
}

/** What one end of a refused handshake knows about both ends. */
export interface ProtocolRefusal {
  /** This end: its package version, protocol and the capabilities it requires of the daemon. */
  readonly host: {
    readonly version: string
    readonly protocol: ExecHostProtocolVersion
    readonly requires: readonly string[]
  }
  /** The other end: the daemon's identity, protocol and the capabilities it implements. */
  readonly daemon: ExecHostDaemonIdentity & {
    readonly protocol: ExecHostProtocolVersion
    readonly capabilities: readonly string[]
  }
}

/**
 * Name the capabilities `provided` does not cover.
 * @param required - capability names one end needs.
 * @param provided - capability names the other end reports.
 * @returns the required names that are absent, in the order `required` lists them.
 */
export function missingCapabilities(required: readonly string[], provided: readonly string[]): string[] {
  return required.filter(name => !provided.includes(name))
}

/** A capability list as a sentence names it. */
function describeCapabilities(names: readonly string[]): string {
  return names.length === 0 ? 'no capabilities' : `capabilities ${names.join(', ')}`
}

/**
 * Compose the message of a refused handshake. Both ends build it from what they know, so the same facts are named
 * whether the daemon or the host made the decision.
 * @param facts - both ends' versions, protocols and capability lists.
 * @returns the message: both versions and protocols, the missing capabilities, the artifact path and the action.
 */
export function protocolUnsupportedMessage(facts: ProtocolRefusal): string {
  const { host, daemon } = facts
  const missing = missingCapabilities(host.requires, daemon.capabilities)
  const majorDiffers = host.protocol.major !== daemon.protocol.major
  const reason = majorDiffers
    ? 'A connection never mixes protocol majors.'
    : `The daemon does not provide ${missing.join(', ')}.`
  const older = daemon.protocol.major < host.protocol.major ? 'the daemon' : 'this Harness'
  const action = majorDiffers
    ? `Upgrade ${older} so both ends speak protocol ${Math.max(daemon.protocol.major, host.protocol.major)}; a transport that installs daemons replaces an older same-major one by itself, and a major difference needs a person.`
    : `Upgrade the daemon to a release that provides ${missing.join(', ')}; a transport that installs daemons replaces an older one by itself.`
  return `The execution host daemon at ${daemon.path} is version ${daemon.version} speaking protocol ${daemon.protocol.major}.${daemon.protocol.minor} with ${describeCapabilities(daemon.capabilities)}; this Harness is version ${host.version} speaking protocol ${host.protocol.major}.${host.protocol.minor} and requires ${describeCapabilities(host.requires)}. ${reason} ${action}`
}

/**
 * Smallest `maxFrameBytes` and `maxMessageBytes` a connection accepts, so that every `part` frame carries message bytes
 * and every handshake message fits.
 */
export const MIN_LIMIT_BYTES = 1024

/**
 * Bounds a daemon applies to a connection until its `auth` request sets the host's limits:
 * one small outstanding request.
 */
export const HANDSHAKE_LIMITS: RpcLimits = { maxFrameBytes: 64 * 1024, maxMessageBytes: 64 * 1024, maxPending: 1, cancelGraceMs: 10_000 }

/** What a `run` request names by hash and a daemon keeps per connection: a function source and its origin method names. */
export interface RunDefinition {
  /** Source text of the function. */
  readonly source: string
  /** Names of the `env.origin` methods its runs expose, in order. */
  readonly methods: readonly string[]
}

/**
 * Name a definition on a connection; the host and the daemon compute it alike.
 * @param definition - function source and origin method names.
 * @returns the SHA-256 hex digest of the JSON encoding of `[source, methods]`, which differs between definitions whose
 * source or method names differ.
 */
export function definitionHash(definition: RunDefinition): string {
  return createHash('sha256').update(JSON.stringify([definition.source, definition.methods])).digest('hex')
}

const positive = z.number().int().positive()
const failureSchema = z.object({ name: z.string(), message: z.string(), code: z.string().optional() }).strict()
/** A copy's direction as its requester sees it: an upload sends the requester's file to the serving peer. */
const copyDirection = z.enum(['upload', 'download'])
type CopyDirection = z.infer<typeof copyDirection>
const messages = [
  z.object({ type: z.literal('request'), id: positive, method: z.string(), params: z.unknown() }).strict(),
  // Starts a file copy as request `id`, the only frame that names its direction. The serving peer validates `path`
  // and `options`.
  z.object({ type: z.literal('copy'), id: positive, direction: copyDirection, path: z.string(), options: z.unknown() }).strict(),
  z.object({ type: z.literal('result'), id: positive, value: z.unknown() }).strict(),
  z.object({ type: z.literal('error'), id: positive, error: failureSchema }).strict(),
] as const
/** A request or its answer, sent as one frame or reassembled from `part` frames. */
const messageSchema = z.discriminatedUnion('type', messages)
const frameSchema = z.discriminatedUnion('type', [
  ...messages,
  z.object({ type: z.literal('cancel'), id: positive }).strict(),
  // File bytes of copy `id`; `reply` marks the bytes of a download, which the serving peer sends back. Empty `data`
  // ends the stream.
  z.object({
    type: z.literal('stream'), id: positive, reply: z.boolean(),
    data: z.instanceof(Uint8Array).refine(data => data.length <= STREAM_CHUNK_BYTES),
  }).strict(),
  // Returns `slots` frames of credit to the sender of copy `id`'s stream; `reply` means what it means on `stream`.
  z.object({ type: z.literal('credit'), id: positive, reply: z.boolean(), slots: positive.max(STREAM_WINDOW) }).strict(),
  // One slice of a message encoding of `size` bytes; `reply` marks an answer to the receiver's request `id`.
  z.object({ type: z.literal('part'), id: positive, reply: z.boolean(), size: positive, data: z.instanceof(Uint8Array) }).strict(),
])
type Message = z.infer<typeof messageSchema>
type Frame = z.infer<typeof frameSchema>

/** Whether a message answers a request, rather than starting one. */
function answers(message: Message): boolean {
  return message.type === 'result' || message.type === 'error'
}

let partOverhead: number | undefined
let streamOverhead: number | undefined

/**
 * Bytes of a `part` frame besides its data, for the largest id and size and a five-byte data length. Measured on first
 * use, so importing this module encodes nothing.
 * @returns the byte count.
 */
function partOverheadBytes(): number {
  partOverhead ??= serialize({ type: 'part', id: Number.MAX_SAFE_INTEGER, reply: false, size: Number.MAX_SAFE_INTEGER, data: new Uint8Array(0) }).length + 4
  return partOverhead
}

/**
 * Bytes of a `stream` frame besides its data, for the largest id and a five-byte data length.
 * @returns the byte count.
 */
function streamOverheadBytes(): number {
  streamOverhead ??= serialize({ type: 'stream', id: Number.MAX_SAFE_INTEGER, reply: false, data: new Uint8Array(0) }).length + 4
  return streamOverhead
}

/**
 * Smallest data of a `part` frame other than the last part of its message. Senders fill each frame, which holds at
 * least {@link MIN_LIMIT_BYTES}, so a message travels in a bounded number of parts.
 * @returns the byte count.
 */
export function minPartBytes(): number {
  return MIN_LIMIT_BYTES - partOverheadBytes()
}

const CANCELLED = 'Execution host request cancelled by its caller'

/**
 * Serve one request from the other peer.
 * @param method - requested operation name.
 * @param params - unvalidated parameters, as structured clone delivers them.
 * @param signal - aborts when the requester cancels or the connection closes.
 * @returns a value structured clone supports; `undefined` is preserved.
 */
export type RpcHandler = (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>

/** One peer's end of a copy's byte stream: the peer either sends the file or receives it. */
export type RpcFileStream =
  | { readonly sender: StreamSender; readonly inbox?: never }
  | { readonly sender?: never; readonly inbox: StreamInbox }

/**
 * Serve one copy from the other peer. Once this resolves, the peer ends a download's stream and answers the copy; a
 * rejection fails the copy.
 * @param path - the file's path on this peer, unvalidated.
 * @param options - unvalidated transfer options, as structured clone delivers them.
 * @param stream - this peer's end of the stream: the inbox of an upload, the sender of a download.
 * @param signal - aborts when the requester cancels or the connection closes.
 */
export type RpcCopyHandler = (path: string, options: unknown, stream: RpcFileStream, signal: AbortSignal) => Promise<void>

/** Bounds applied to every frame, every message and to concurrently served requests. */
export interface RpcLimits {
  /**
   * Largest frame payload, without its 4-byte length prefix, either peer may send or receive; at least
   * {@link MIN_LIMIT_BYTES} and at most `maxMessageBytes`.
   */
  readonly maxFrameBytes: number
  /**
   * Largest message encoding either peer may send, in one frame or as `part` frames, or reassemble, and largest total
   * of the encodings a peer sends as parts at one time; at least {@link MIN_LIMIT_BYTES}.
   */
  readonly maxMessageBytes: number
  /** Largest number of outstanding requests in each direction. */
  readonly maxPending: number
  /** Time the other peer has to answer a cancelled request before this peer closes the connection. */
  readonly cancelGraceMs: number
}

/**
 * The other peer reported a failure for one request. `name`, `message` and `code` are those of the error its handler
 * threw, so the requester sees that error's identity.
 */
export class RemoteRequestError extends Error {
  /** The remote error's string `code`, such as an errno name or a `HarnessError` code. */
  declare readonly code?: string

  /** @param failure - the remote error's name, message and optional code. */
  constructor(failure: z.infer<typeof failureSchema>) {
    super(failure.message)
    this.name = failure.name
    if (failure.code !== undefined) this.code = failure.code
  }
}

/** A request was refused because the peer had already closed; it was never sent. */
export class RpcNotSentError extends Error {
  override name = 'RpcNotSentError'
}

/** The other peer closed its stream at a frame boundary. */
export class RpcDisconnectedError extends Error {
  override name = 'RpcDisconnectedError'
  constructor() {
    super('Execution host peer disconnected; the outcome of pending requests is unknown')
  }
}

/**
 * Normalize a rejection, including errors created in another realm such as a `node:vm` context.
 * @param error - any thrown value.
 * @returns the value itself when it is a native error, otherwise an Error with its text.
 */
export function asError(error: unknown): Error {
  return types.isNativeError(error) ? error : new Error(String(error))
}

/** Fields of a thrown error as code can set them: any value, not only the strings its type declares. */
export interface ThrownFields {
  readonly name: unknown
  readonly message: unknown
  readonly code?: unknown
}

/**
 * Describe a thrown value for an error frame. Handlers can throw any value, including one whose fields are not strings
 * or cannot be read, so describing never fails.
 * @param error - any thrown value, including errors created in another realm.
 * @returns its name and message as strings, and its `code` when that is a string.
 */
/** Bytes an error frame needs besides its name and message, with room to spare. */
const ERROR_FRAME_FIELDS = 128

function failureOf(error: unknown): ExecHostRemoteFailure {
  try {
    const { name, message, code }: ThrownFields = asError(error)
    const failure = { name: String(name), message: String(message) }
    return typeof code === 'string' ? { ...failure, code } : failure
  } catch {
    return { name: 'Error', message: 'Execution host request failed with a value that cannot be described' }
  }
}

/**
 * Copy byte ranges into memory of their own: decoded typed arrays view the memory they were decoded from, which must
 * hold nothing but this frame or message.
 * @param pieces - consecutive ranges.
 * @param size - their total length.
 * @returns a buffer outside Node's shared allocation pool.
 */
function join(pieces: readonly Uint8Array[], size: number): Buffer {
  const bytes = Buffer.allocUnsafeSlow(size)
  let offset = 0
  for (const piece of pieces) {
    bytes.set(piece, offset)
    offset += piece.length
  }
  return bytes
}

/** Tag byte V8 writes before its serialization format version. */
const V8_VERSION_TAG = 0xff

/**
 * Read the V8 serialization format version a payload starts with.
 * @param bytes - a `node:v8` encoding.
 * @returns the version following the version tag, or undefined when the payload has no complete version.
 */
function v8FormatVersion(bytes: Uint8Array): number | undefined {
  if (bytes[0] !== V8_VERSION_TAG) return undefined
  let version = 0
  let shift = 0
  for (const byte of bytes.subarray(1, 6)) {
    version += (byte & 0x7f) * 2 ** shift
    if ((byte & 0x80) === 0) return version
    shift += 7
  }
  return undefined
}

let localFormatVersion: number | undefined

/**
 * V8 serialization format version this runtime writes and reads; V8 reads older versions and rejects newer ones.
 * @returns the format version of this process's `node:v8` implementation.
 */
function supportedFormatVersion(): number {
  if (localFormatVersion === undefined) {
    const probed = v8FormatVersion(serialize(undefined))
    /* v8 ignore next -- node:v8 always prefixes its encoding with the version tag and version. */
    if (probed === undefined) throw /* plain-error: A missing version header is an invariant failure of this Node runtime. */ new Error('Execution host cannot determine its V8 serialization format version')
    localFormatVersion = probed
  }
  return localFormatVersion
}

/**
 * Decode one frame or reassembled message.
 * @param bytes - the encoding, in memory of its own.
 * @returns the unvalidated value.
 */
function decode(bytes: Buffer): unknown {
  const peerVersion = v8FormatVersion(bytes)
  if (peerVersion !== undefined) {
    const localVersion = supportedFormatVersion()
    if (peerVersion > localVersion) {
      throw /* plain-error: A format version mismatch closes the peer, whose owner reports the close. */ new Error(`Execution host peer sent a frame in V8 serialization format version ${peerVersion}, but this peer supports up to version ${localVersion}; both ends must run Node.js or Electron versions whose V8 serialization format versions match.`)
    }
  }
  try {
    return deserialize(bytes)
  } catch (error) {
    throw new Error(`Execution host peer sent an undecodable frame: ${asError(error).message}`, { cause: error })
  }
}

/** A message whose `part` frames are still arriving. */
interface Incoming {
  readonly size: number
  received: number
  /**
   * Slices received so far; dropped once the reply's request is abandoned, after which later slices are only counted
   * and the message no longer counts toward the bytes this peer keeps.
   */
  pieces: Uint8Array[] | undefined
}

/** A request this peer sent that the other peer has not answered. */
interface Outstanding extends PromiseWithResolvers<unknown> {
  /** Whether the request was cancelled without waiting for its answer, which is then dropped as it arrives. */
  abandoned: boolean
  /** This peer's end of a copy's stream; absent for any other request. */
  readonly stream: RpcFileStream | undefined
}

/** A message waiting until the messages its peer sends as parts leave room for it. */
interface Queued {
  readonly size: number
  readonly turn: PromiseWithResolvers<void>
}

/**
 * One symmetric request peer. A closed peer rejects every pending request and
 * aborts every served request; it never reconnects or replays a request.
 */
export class RpcPeer {
  private readonly input: Readable
  private readonly output: Writable
  private limits: RpcLimits
  private readonly handler: RpcHandler | undefined
  private readonly copyHandler: RpcCopyHandler | undefined
  /** The one method served until {@link endHandshake}; undefined once every frame is accepted. */
  private handshake: string | undefined
  private readonly pending = new Map<number, Outstanding>()
  private readonly cancelDeadlines = new Map<number, NodeJS.Timeout>()
  /** Requests whose handler runs or whose answer is being queued; a cancellation aborts either. */
  private readonly served = new Map<number, { readonly controller: AbortController; readonly stream: RpcFileStream | undefined }>()
  /** The other peer's requests, and answers to this peer's requests, whose parts are still arriving. */
  private readonly partial = { request: new Map<number, Incoming>(), reply: new Map<number, Incoming>() }
  /** Total size of the partially received messages whose parts this peer keeps; at most `maxMessageBytes`. */
  private retained = 0
  /** Total size of the messages this peer is sending as parts; at most `maxMessageBytes`, which the receiver enforces. */
  private splitting = 0
  /** Messages to send as parts once `splitting` leaves room, in the order they were sent. */
  private readonly queued: Queued[] = []
  private nextId = 1
  private writeTail = Promise.resolve()
  private failure: Error | undefined
  private readonly lifetime = new AbortController()
  private readonly closedWith = Promise.withResolvers<Error>()

  /** Resolves with the close reason once the peer fails or is closed. */
  readonly closed: Promise<Error> = this.closedWith.promise

  /**
   * Start reading frames from `input`.
   * @param input - frames from the other peer, as bytes.
   * @param output - frames to the other peer.
   * @param limits - frame, message and concurrency bounds.
   * @param handler - serves inbound requests; absent rejects every inbound request.
   * @param options - `copyHandler` serves inbound copies; absent, an inbound copy closes the peer. `handshake` names a method
   * such as `auth`: until {@link endHandshake}, the peer closes on any frame but a request for it, a part of a request
   * or a cancellation. Absent, the peer accepts every frame from the start.
   */
  constructor(
    input: Readable, output: Writable, limits: RpcLimits, handler?: RpcHandler,
    options: { readonly copyHandler?: RpcCopyHandler; readonly handshake?: string } = {},
  ) {
    this.input = input
    this.output = output
    this.limits = limits
    this.handler = handler
    this.copyHandler = options.copyHandler
    this.handshake = options.handshake
    input.on('error', (error) => { this.close(error) })
    output.on('error', (error) => { this.close(error) })
    void this.read().then(
      () => { this.close(new RpcDisconnectedError()) },
      (error: unknown) => { this.close(asError(error)) },
    )
  }

  /** Whether the peer has closed; every later request rejects. */
  get failed(): boolean {
    return this.failure !== undefined
  }

  /**
   * End the handshake and apply the bounds it agreed, as a daemon does once `auth` has succeeded.
   * @param limits - the bounds for later frames and requests.
   */
  endHandshake(limits: RpcLimits): void {
    this.limits = limits
    this.handshake = undefined
  }

  /**
   * Open this peer's end of the byte stream of copy `id`.
   * @param id - the copy's request id.
   * @param direction - the copy's direction.
   * @param requester - whether this peer requested the copy.
   * @returns the sender or the inbox.
   */
  private openStream(id: number, direction: CopyDirection, requester: boolean): RpcFileStream {
    const reply = direction === 'download'
    // The requester of a download and the serving peer of an upload receive the file.
    if (requester === reply) return { inbox: new StreamInbox((slots) => { this.post({ type: 'credit', id, reply, slots }) }) }
    return { sender: new StreamSender(data => this.writeFrame(serialize({ type: 'stream', id, reply, data })), this.chunkBytes()) }
  }

  /** Largest `data` of a `stream` frame, so that the whole encoded frame fits `maxFrameBytes`. */
  private chunkBytes(): number { return Math.min(STREAM_CHUNK_BYTES, this.limits.maxFrameBytes - streamOverheadBytes()) }

  /**
   * Send one request. Parameters that structured clone cannot copy, or whose message exceeds `maxMessageBytes`,
   * reject before the request is sent or takes a pending slot. A request cancelled before any of its frames was sent,
   * including one waiting to be sent as parts, rejects at once with the abort reason and frees its slot. A sent request
   * that is cancelled posts `cancel` and keeps its slot until the other peer answers; a peer that does not answer within
   * `cancelGraceMs` is closed, which rejects every pending request.
   * @param method - operation name served by the other peer.
   * @param params - parameters, copied by structured clone.
   * @param signal - cancellation; a cancelled request is not rolled back on the other peer.
   * @param options - `awaitStop` settles a sent request that is cancelled with the other peer's answer instead of the
   * abort reason: a `result` resolves with its value and an `error` rejects with {@link RemoteRequestError}. Without it,
   * such a request rejects at once with the abort reason and its answer is dropped.
   * @returns the unvalidated result.
   */
  async request(method: string, params: unknown, signal?: AbortSignal, options?: { readonly awaitStop?: boolean }): Promise<unknown> {
    const id = this.allocate(signal)
    return await this.start({ type: 'request', id, method, params }, signal, options?.awaitStop === true)
  }

  /**
   * Request one file copy and run this peer's end of it. The copy is sent and cancelled as {@link request} describes,
   * and a sent copy settles with the other peer's answer. `transfer` starts once the copy is queued. If it fails while
   * the copy is outstanding, the copy is cancelled and rejects with that failure; a failure after a `result` also rejects
   * the copy. The copy settles only after `transfer` has, even when answered or cancelled.
   * @param direction - `upload` sends this peer's file to the other peer; `download` receives the other peer's file.
   * @param path - the file's path on the other peer, which validates it.
   * @param options - transfer options the other peer validates, copied by structured clone.
   * @param transfer - this peer's file I/O on its end of the stream: the sender of an upload, the inbox of a download.
   * The peer ends an upload's stream once it resolves.
   * @param signal - cancellation; a cancelled copy is not rolled back on the other peer.
   */
  async copy(
    direction: CopyDirection, path: string, options: unknown, transfer: (stream: RpcFileStream) => Promise<void>, signal?: AbortSignal,
  ): Promise<void> {
    const id = this.allocate(signal)
    const stream = this.openStream(id, direction, true)
    await this.start({ type: 'copy', id, direction, path, options }, signal, true, { stream, transfer })
  }

  /**
   * Take the id of a new request.
   * @param signal - the request's cancellation.
   * @returns the id; throws when the request is already cancelled, the peer has closed or its slots are full.
   */
  private allocate(signal: AbortSignal | undefined): number {
    signal?.throwIfAborted()
    if (this.failure !== undefined) throw new RpcNotSentError(this.failure.message, { cause: this.failure })
    if (this.pending.size >= this.limits.maxPending) throw new Error('Execution host pending request limit reached')
    return this.nextId++
  }

  private async start(
    message: Extract<Message, { type: 'request' | 'copy' }>, signal: AbortSignal | undefined, awaitStop: boolean,
    copy?: { readonly stream: RpcFileStream; readonly transfer: (stream: RpcFileStream) => Promise<void> },
  ): Promise<unknown> {
    const { id } = message
    const stream = copy?.stream
    // A copy also stops when its own file I/O fails.
    const ioFailure = copy === undefined ? undefined : new AbortController()
    let stop = signal
    if (ioFailure !== undefined) stop = signal === undefined ? ioFailure.signal : AbortSignal.any([signal, ioFailure.signal])
    const payload = this.encode(message)
    const result: Outstanding = { ...Promise.withResolvers<unknown>(), abandoned: false, stream }
    this.pending.set(id, result)
    // Stops queueing the remaining parts of a cancelled request.
    const sending = new AbortController()
    let sent = false
    /* jscpd:ignore-start -- the same cancellation bookkeeping as the SSH helper peer, which owns SSH-specific
       framing, request classes and diagnostics; a shared peer package is deferred until a third consumer exists. */
    // A cancelled id keeps its slot until the other peer settles it, so both peers count the same requests.
    const abort = (event: Event): void => {
      const reason = asError((event.target as AbortSignal).reason)
      stopStream(stream, reason)
      // A copy's file I/O can outlast its answer, and a reply can arrive before this listener is removed; only an
      // outstanding request is cancelled.
      if (this.pending.get(id) !== result) return
      sending.abort()
      if (!sent) {
        // The other peer has received no frame of this request, so it holds no slot for it.
        this.pending.delete(id)
        result.reject(reason)
        return
      }
      if (!awaitStop) {
        result.reject(reason)
        // Parts of the answer received so far are dropped; its remaining parts are only counted.
        result.abandoned = true
        const reply = this.partial.reply.get(id)
        if (reply !== undefined) this.discard(reply)
      }
      // A peer that keeps running cancelled work would hold this slot forever; closing frees every slot.
      this.cancelDeadlines.set(id, setTimeout(() => {
        this.close(new Error(`Execution host peer did not stop a cancelled request within ${this.limits.cancelGraceMs} ms`))
      }, this.limits.cancelGraceMs))
      this.post({ type: 'cancel', id })
    }
    stop?.addEventListener('abort', abort, { once: true })
    const queued = this.transmit(message, payload, sending.signal, () => { sent = true }).catch(() => {
      // A cancelled request stops its own queue; a failed write closes the peer.
    })
    // Settles with the failure of this peer's file I/O, if any.
    const io = copy === undefined ? undefined : queued.then(async () => {
      stop?.throwIfAborted()
      this.lifetime.signal.throwIfAborted()
      await copy.transfer(copy.stream)
      await copy.stream.sender?.end()
    }).then(() => undefined, (cause: unknown) => {
      const error = asError(cause)
      // A failure of the file I/O cancels a copy that is outstanding and not yet cancelled.
      if (this.pending.get(id) === result && stop?.aborted !== true) ioFailure?.abort(error)
      return error
    })
    try {
      const value = await result.promise
      const error = await io
      if (error !== undefined) throw error
      return value
    } catch (error) {
      await io
      ioFailure?.signal.throwIfAborted()
      throw error
    } finally {
      stop?.removeEventListener('abort', abort)
      /* jscpd:ignore-end */
    }
  }

  /**
   * Reject pending requests, abort served requests, drop partially received messages and destroy both streams. Idempotent.
   * @param error - the reason reported to every pending request.
   */
  close(error: Error): void {
    if (this.failure !== undefined) return
    this.failure = error
    this.lifetime.abort(error)
    for (const pending of this.pending.values()) {
      stopStream(pending.stream, error)
      pending.reject(error)
    }
    this.pending.clear()
    for (const deadline of this.cancelDeadlines.values()) clearTimeout(deadline)
    this.cancelDeadlines.clear()
    for (const { controller } of this.served.values()) controller.abort(error)
    this.served.clear()
    this.partial.request.clear()
    this.partial.reply.clear()
    this.retained = 0
    for (const { turn } of this.queued.splice(0)) turn.reject(error)
    this.input.destroy()
    this.output.destroy()
    this.closedWith.resolve(error)
  }

  /**
   * Encode a request or answer.
   * @param message - the message.
   * @returns its encoding; throws when structured clone cannot copy a value or the encoding exceeds `maxMessageBytes`.
   */
  private encode(message: Message): Buffer {
    let payload: Buffer
    try {
      payload = serialize(message)
    } catch (error) {
      throw new Error(`Execution host cannot send a value that structured clone does not support: ${asError(error).message}`, { cause: error })
    }
    const { maxMessageBytes } = this.limits
    if (payload.length > maxMessageBytes) throw new Error(`Execution host message of ${payload.length} bytes exceeds maxMessageBytes (${maxMessageBytes})`)
    return payload
  }

  /**
   * Queue an encoded message as one frame, or as `part` frames when it exceeds `maxFrameBytes`. A message sent as parts
   * first waits until the messages this peer is sending as parts leave room for it within `maxMessageBytes`.
   * @param message - the message, for the id and direction of its parts.
   * @param payload - its encoding.
   * @param signal - stops waiting and queueing further parts.
   * @param started - called as the message's first frame is queued.
   * @returns settles once the last frame is queued; rejects when the signal or the closing peer stops it first.
   */
  private async transmit(message: Message, payload: Buffer, signal: AbortSignal, started?: () => void): Promise<void> {
    const { maxFrameBytes } = this.limits
    if (payload.length <= maxFrameBytes) {
      started?.()
      void this.write(payload)
      return
    }
    signal.throwIfAborted()
    const waiting = this.reserve(payload.length, signal)
    if (waiting !== undefined) await waiting
    try {
      const part = { type: 'part', id: message.id, reply: answers(message), size: payload.length } as const
      // Limits below MIN_LIMIT_BYTES yield parts the receiver refuses rather than an endless loop.
      const room = Math.max(1, maxFrameBytes - partOverheadBytes())
      for (let offset = 0; offset < payload.length; offset += room) {
        signal.throwIfAborted()
        if (this.failure !== undefined) throw this.failure
        if (offset === 0) started?.()
        const written = this.write(serialize({ ...part, data: payload.subarray(offset, offset + room) }))
        // Waiting for each part lets frames of other messages in between and follows the stream's backpressure.
        if (offset + room < payload.length) await written
      }
    } finally {
      // A stopped message's cancellation is queued already; a stopped answer is no longer kept by its receiver.
      this.splitting -= payload.length
      this.admitQueued()
    }
  }

  /**
   * Take room for a message to send as parts, in the order messages arrive.
   * @param size - the message's encoding size.
   * @param signal - stops waiting.
   * @returns undefined when the room is taken at once, otherwise settles once it is taken; rejects when the signal or
   * the closing peer stops the wait.
   */
  private reserve(size: number, signal: AbortSignal): Promise<void> | undefined {
    if (this.queued.length === 0 && this.splitting + size <= this.limits.maxMessageBytes) {
      this.splitting += size
      return undefined
    }
    const entry: Queued = { size, turn: Promise.withResolvers<void>() }
    this.queued.push(entry)
    const abort = (): void => {
      const index = this.queued.indexOf(entry)
      // The room was taken just before the abort; the sender stops at its first part and returns it.
      /* v8 ignore next -- needs an abort between taking the room and the waiting sender's continuation. */
      if (index === -1) return
      this.queued.splice(index, 1)
      entry.turn.reject(asError(signal.reason))
      this.admitQueued()
    }
    signal.addEventListener('abort', abort, { once: true })
    return entry.turn.promise.finally(() => { signal.removeEventListener('abort', abort) })
  }

  /** Give room to the waiting messages that fit, in order. */
  private admitQueued(): void {
    const { maxMessageBytes } = this.limits
    for (let next = this.queued[0]; next !== undefined && this.splitting + next.size <= maxMessageBytes; next = this.queued[0]) {
      this.queued.shift()
      this.splitting += next.size
      next.turn.resolve()
    }
  }

  /**
   * Queue a frame that must fit in one: a cancellation, or an error answering a request. These errors come from this
   * peer and carry no code; one whose name or message would not fit keeps its start and ends with an ellipsis.
   */
  private post(frame: Frame): void {
    const payload = serialize(frame)
    if (frame.type !== 'error' || payload.length <= this.limits.maxFrameBytes) {
      void this.write(payload)
      return
    }
    // Each text takes at most two bytes per UTF-16 code unit; ERROR_FRAME_FIELDS bytes hold the rest of the frame.
    const room = Math.floor((this.limits.maxFrameBytes - ERROR_FRAME_FIELDS) / 4)
    const cut = (text: string): string => text.length <= room ? text : `${text.slice(0, room - 1)}…`
    const error = { ...frame.error, name: cut(frame.error.name), message: cut(frame.error.message) }
    void this.write(serialize({ ...frame, error }))
  }

  /**
   * Queue one frame behind earlier frames; a failed write closes the peer.
   * @param payload - the frame's encoding.
   * @returns settles once the frame is written, dropped by a closed peer, or its failure has closed the peer.
   */
  private write(payload: Buffer): Promise<void> {
    void this.writeFrame(payload)
    return this.writeTail
  }

  /**
   * Queue one frame behind earlier frames.
   * @param payload - the frame's encoding.
   * @returns resolves once the frame is written; rejects when the write fails, or the peer or its output closes first.
   */
  private writeFrame(payload: Buffer): Promise<void> {
    const header = Buffer.allocUnsafe(4)
    header.writeUInt32BE(payload.length)
    const written = this.writeTail.then(() => new Promise<void>((resolve, reject) => {
      if (this.failure !== undefined) {
        reject(this.failure)
        return
      }
      const closed = (): void => { done(this.lifetime.signal.reason as Error) }
      const outputClosed = (): void => { done(streamFault('Execution host output closed during a write')) }
      const done = (error: Error | null | undefined): void => {
        this.output.off('close', outputClosed)
        this.lifetime.signal.removeEventListener('abort', closed)
        if (error == null) resolve()
        else reject(error)
      }
      this.output.once('close', outputClosed)
      this.lifetime.signal.addEventListener('abort', closed, { once: true })
      this.output.cork()
      this.output.write(header)
      this.output.write(payload, done)
      this.output.uncork()
    }))
    this.writeTail = written.catch((error: unknown) => { this.close(asError(error)) })
    return written
  }

  private async read(): Promise<void> {
    const header = Buffer.alloc(4)
    let headerBytes = 0
    let size = 0
    let pieces: Uint8Array[] = []
    let received = 0
    for await (const chunk of this.input as AsyncIterable<unknown>) {
      if (!(chunk instanceof Uint8Array)) throw new Error('Execution host channel delivered text; frames need a byte stream without an encoding')
      let offset = 0
      while (offset < chunk.length) {
        if (headerBytes < 4) {
          const count = Math.min(4 - headerBytes, chunk.length - offset)
          header.set(chunk.subarray(offset, offset + count), headerBytes)
          headerBytes += count
          offset += count
          if (headerBytes === 4) size = this.frameSize(header)
        } else {
          const count = Math.min(size - received, chunk.length - offset)
          pieces.push(chunk.subarray(offset, offset + count))
          received += count
          offset += count
          if (received === size) {
            const frame = frameSchema.parse(decode(join(pieces, size)))
            pieces = []
            received = 0
            headerBytes = 0
            const { maxMessageBytes } = this.limits
            if (frame.type !== 'part' && size > maxMessageBytes) {
              throw new Error(`Execution host peer sent a message of ${size} bytes, over maxMessageBytes (${maxMessageBytes})`)
            }
            this.receive(frame)
          }
        }
      }
    }
    if (headerBytes > 0) throw new Error('Execution host peer disconnected during a frame; the outcome of pending requests is unknown')
  }

  /**
   * Read a frame's length.
   * @param header - its 4-byte big-endian length prefix.
   * @returns the payload length; throws for an empty or oversized frame.
   */
  private frameSize(header: Buffer): number {
    const size = header.readUInt32BE(0)
    const { maxFrameBytes } = this.limits
    if (size === 0 || size > maxFrameBytes) throw new Error(`Execution host peer sent a frame of ${size} bytes; frames hold 1 to ${maxFrameBytes} bytes`)
    return size
  }

  private receive(frame: Frame): void {
    const { handshake } = this
    if (handshake !== undefined) {
      // A part may carry the handshake request, which is checked here once assembled; a cancellation may stop it.
      const expected = frame.type === 'cancel' || (frame.type === 'part' && !frame.reply)
        || (frame.type === 'request' && frame.method === handshake)
      if (!expected) {
        throw /* plain-error: A protocol violation closes the peer, whose owner reports the close. */ new Error(
          `Execution host peer sent a ${frame.type} frame before completing the ${handshake} handshake`,
        )
      }
    }
    switch (frame.type) {
      case 'part':
        this.assemble(frame)
        return
      case 'result':
      case 'error': {
        // An error also ends an answer whose remaining parts its sender stopped sending.
        this.drop(this.partial.reply, frame.id)
        const pending = this.settle(frame.id)
        if (pending === undefined) return
        const { stream } = pending
        // A copy succeeds only once its stream has ended.
        if (frame.type === 'result' && (stream === undefined || (stream.sender ?? stream.inbox).ended)) {
          pending.resolve(frame.value)
          return
        }
        const error = frame.type === 'error'
          ? new RemoteRequestError(frame.error)
          : streamFault('Execution host peer answered a copy before its stream ended')
        stopStream(stream, error)
        pending.reject(error)
        return
      }
      case 'cancel':
        // A requester that stops sending a request keeps its slot until the request is answered.
        if (this.drop(this.partial.request, frame.id)) this.post({ type: 'error', id: frame.id, error: { name: 'Error', message: CANCELLED } })
        else this.served.get(frame.id)?.controller.abort(new Error(CANCELLED))
        return
      // Frames of a stream can still arrive after its copy was cancelled or answered; those are ignored.
      case 'stream': {
        const stream = frame.reply ? this.pending.get(frame.id)?.stream : this.served.get(frame.id)?.stream
        if (stream?.sender !== undefined) throw streamFault('Execution host peer sent file bytes in the wrong direction')
        stream?.inbox.push(frame.data)
        return
      }
      case 'credit': {
        const stream = frame.reply ? this.served.get(frame.id)?.stream : this.pending.get(frame.id)?.stream
        stream?.sender?.grant(frame.slots)
        return
      }
      case 'copy': {
        const { id, direction, path, options } = frame
        const handler = this.admit(id, this.copyHandler)
        const stream = this.openStream(id, direction, false)
        this.serve(id, signal => handler(path, options, stream, signal), stream)
        return
      }
      case 'request': {
        const { id, method, params } = frame
        const handler = this.admit(id, this.handler)
        this.serve(id, signal => handler(method, params, signal))
      }
    }
  }

  /** Collect one `part` frame; a completed message is validated and received like a single frame. */
  private assemble({ id, reply, size, data }: Extract<Frame, { type: 'part' }>): void {
    const partial = reply ? this.partial.reply : this.partial.request
    const { maxMessageBytes } = this.limits
    let incoming = partial.get(id)
    if (incoming === undefined && size > maxMessageBytes) {
      throw new Error(`Execution host peer sent a message of ${size} bytes, over maxMessageBytes (${maxMessageBytes})`)
    }
    const received = (incoming?.received ?? 0) + data.length
    if ((incoming !== undefined && size !== incoming.size) || received > size) throw new Error('Execution host peer sent inconsistent message parts')
    if (received < size && data.length < minPartBytes()) {
      throw new Error(`Execution host peer sent a part of ${data.length} bytes before the last part of its message; such parts carry at least ${minPartBytes()} bytes`)
    }
    if (incoming === undefined) {
      let kept = true
      if (reply) {
        const outstanding = this.pending.get(id)
        // Answers to no outstanding request are ignored, as their single frames are.
        if (outstanding === undefined) return
        kept = !outstanding.abandoned
      } else {
        // Only the assembled message tells a request from a copy, so its first part needs either handler.
        this.admit(id, this.handler ?? this.copyHandler)
      }
      if (kept && this.retained + size > maxMessageBytes) {
        throw new Error(`Execution host peer sent parts of messages totalling ${this.retained + size} bytes at once, over maxMessageBytes (${maxMessageBytes})`)
      }
      if (kept) this.retained += size
      incoming = { size, received: 0, pieces: kept ? [] : undefined }
      partial.set(id, incoming)
    }
    incoming.received = received
    incoming.pieces?.push(data)
    if (received < size) return
    const { pieces } = incoming
    this.drop(partial, id)
    if (pieces === undefined) {
      // The dropped answer of an abandoned request still frees its slot.
      this.settle(id)
      return
    }
    const message = messageSchema.parse(decode(join(pieces, size)))
    if (message.id !== id || answers(message) !== reply) throw new Error('Execution host peer sent inconsistent message parts')
    this.receive(message)
  }

  /**
   * Stop receiving a partially received message.
   * @param partial - the requests or the answers whose parts are arriving.
   * @param id - the message's request id.
   * @returns whether the message was arriving.
   */
  private drop(partial: Map<number, Incoming>, id: number): boolean {
    const incoming = partial.get(id)
    if (incoming === undefined) return false
    partial.delete(id)
    this.discard(incoming)
    return true
  }

  /** Stop keeping the parts of a partially received message; its later parts are only counted. */
  private discard(incoming: Incoming): void {
    if (incoming.pieces !== undefined) this.retained -= incoming.size
    incoming.pieces = undefined
  }

  /**
   * Release the slot and cancellation deadline of a request the other peer has answered.
   * @param id - the request.
   * @returns its resolvers, or undefined when it is not outstanding.
   */
  private settle(id: number): Outstanding | undefined {
    const pending = this.pending.get(id)
    if (pending === undefined) return undefined
    this.pending.delete(id)
    clearTimeout(this.cancelDeadlines.get(id))
    this.cancelDeadlines.delete(id)
    return pending
  }

  /**
   * Admit a request or copy the other peer starts, as one frame or by its first part.
   * @param id - the request.
   * @param handler - what serves it.
   * @returns the handler; throws when it is absent, the id is in use or the slots are full.
   */
  private admit<Handler>(id: number, handler: Handler | undefined): Handler {
    const { served, partial: { request } } = this
    if (handler === undefined || served.has(id) || request.has(id) || served.size + request.size >= this.limits.maxPending) {
      throw new Error('Execution host peer sent an unexpected or excessive request')
    }
    return handler
  }

  /**
   * Run the handler of an admitted request and answer it.
   * @param id - the request.
   * @param run - the handler call.
   * @param stream - this peer's end of the stream, for a copy.
   */
  private serve(id: number, run: (signal: AbortSignal) => Promise<unknown>, stream?: RpcFileStream): void {
    const controller = new AbortController()
    controller.signal.addEventListener('abort', () => { stopStream(stream, asError(controller.signal.reason)) }, { once: true })
    this.served.set(id, { controller, stream })
    void (async () => {
      let answer: Message
      try {
        const value = await run(controller.signal)
        await stream?.sender?.end()
        answer = { type: 'result', id, value }
      } catch (error) {
        const failure = failureOf(error)
        stopStream(stream, streamFault(failure.message))
        answer = { type: 'error', id, error: failure }
      }
      try {
        await this.transmit(answer, this.encode(answer), controller.signal)
      } catch (error) {
        // The answer cannot be cloned, exceeds maxMessageBytes, or was cancelled while its parts were queued; report that instead.
        this.post({ type: 'error', id, error: failureOf(error) })
      } finally {
        this.served.delete(id)
      }
    })()
  }
}

/**
 * Stop a copy's stream when the copy fails or is cancelled, which releases file I/O waiting on it.
 * @param stream - this peer's end; absent for a request that is not a copy.
 * @param reason - what that file I/O fails with.
 */
function stopStream(stream: RpcFileStream | undefined, reason: Error): void {
  stream?.sender?.stop(reason)
  stream?.inbox?.fail(reason)
}
