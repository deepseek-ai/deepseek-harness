/**
 * `node:v8` stub. Execution environments frame their wire messages with V8 serialization; a browser worker has no
 * environment daemon to reach, so the environment rows mount and report the gap when a connection would send a frame.
 */
import { notImplementedFail } from '../../notImplementedFail.ts'

const MODULE = 'node:v8'

/** Structured-clone serialization (unavailable). */
export const serialize: typeof import('node:v8').serialize = notImplementedFail(MODULE, 'serialize')

/** Structured-clone deserialization (unavailable). */
export const deserialize: typeof import('node:v8').deserialize = notImplementedFail(MODULE, 'deserialize')

/** CommonJS interop marker consumed by the Worker module loader. */
export const __esModule = true

/** CommonJS export for the V8 serialization members the execution environment imports. */
export default { serialize, deserialize } satisfies Partial<typeof import('node:v8')>
