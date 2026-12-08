/** Node Worker bootstrap for the experimental Inspector. */

import { MessagePort, parentPort, workerData } from 'node:worker_threads'
import type { InspectorWorkerBoot, InspectorWorkerControl } from '../shared/bridge/messages/control.ts'
import { parseInspectorHostControl, parseInspectorWorkerConfig } from '../shared/bridge/control-codec.ts'
import { isPlainObject } from '../shared/json.ts'
import { startInspectorWorker } from './server.ts'

if (parentPort === null) throw new Error('experimental inspector: Worker entry loaded on the main thread')
const controlPort = parentPort

const bootData: unknown = workerData
if (!isPlainObject(bootData)
  || !(bootData.hostSourcePort instanceof MessagePort)
  || !(bootData.stallHeartbeat instanceof SharedArrayBuffer)
  || bootData.stallHeartbeat.byteLength < BigInt64Array.BYTES_PER_ELEMENT) {
  throw new Error('experimental inspector: invalid Worker boot data')
}
const boot: InspectorWorkerBoot<MessagePort> = {
  hostSourcePort: bootData.hostSourcePort,
  config: parseInspectorWorkerConfig(bootData.config),
  stallHeartbeat: bootData.stallHeartbeat,
}

let runtime: Awaited<ReturnType<typeof startInspectorWorker>> | undefined
let stopping: Promise<void> | undefined

const stop = (): Promise<void> => {
  stopping ??= (async () => {
    await runtime?.close()
    controlPort.postMessage({ type: 'stopped' } satisfies InspectorWorkerControl)
    controlPort.close()
  })()
  return stopping
}

// The Host sends control messages only after `ready`, so a stall configuration always finds the runtime.
controlPort.on('message', (message: unknown) => {
  try {
    const control = parseInspectorHostControl(message)
    if (control.type === 'configure-stalls') runtime?.configureStalls(control.stall)
    else void stop()
  } catch (error) {
    controlPort.postMessage({
      type: 'failure',
      message: error instanceof Error ? error.message : String(error),
    } satisfies InspectorWorkerControl)
  }
})

/** Start the Worker server and report readiness, or report the failure and stop. */
async function main(): Promise<void> {
  try {
    runtime = await startInspectorWorker(boot)
    controlPort.postMessage({ type: 'ready', ...runtime.endpoint } satisfies InspectorWorkerControl)
  } catch (error) {
    controlPort.postMessage({
      type: 'failure',
      message: error instanceof Error ? error.message : String(error),
    } satisfies InspectorWorkerControl)
    await stop()
  }
}

void main()
