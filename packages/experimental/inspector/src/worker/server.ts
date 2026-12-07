/** Inspector Worker assembly over one Host source port and one loopback endpoint. */

import type { MessagePort } from 'node:worker_threads'
import type { InspectorWorkerBoot } from '../shared/bridge/messages/control.ts'
import type { WorkerToSourceFrame } from '../shared/bridge/messages/observation.ts'
import { createCordisRuntimeTreeReader } from '../shared/cordis/reader.ts'
import { NetworkDomain } from './cdp/domains/network/session.ts'
import { NetworkStore } from './inspection/network-store.ts'
import { CordisDomBackend } from './cdp/domains/dom/index.ts'
import { ClientRuntimeRouter } from './bridge/runtime-rpc.ts'
import { ClientSourceRouter } from './bridge/source-rpc.ts'
import { CordisTreeStore } from './inspection/cordis-store.ts'
import { InspectorEndpoint, type InspectorEndpointInfo } from './bridge/endpoint.ts'
import { InspectorQueryRouter } from './inspection/query-router.ts'
import { InspectorRealmRegistry } from './inspection/realm-store.ts'
import { HostInspectorRealm } from './realms/host/index.ts'
import { StallProfiler } from './inspection/stall-profiler.ts'
import { InspectorSourceRegistry, type SourceConnection } from './bridge/hub.ts'

/** Live Worker runtime. */
export interface InspectorWorkerRuntime {
  readonly endpoint: InspectorEndpointInfo
  close(): Promise<void>
}

/**
 * Assemble and start the Worker-owned source registry, Runtime router, Network domain, and endpoints.
 * @param boot - Validated Worker configuration and transferred Host source port.
 * @returns The listening endpoint and quiescent shutdown owner.
 */
export async function startInspectorWorker(boot: InspectorWorkerBoot<MessagePort>): Promise<InspectorWorkerRuntime> {
  const networkStore = new NetworkStore({
    maxRetainedRequests: boot.config.maxRetainedRequests,
    maxJournalBytes: boot.config.maxJournalBytes,
  })
  const network = new NetworkDomain(networkStore)
  const cordisTrees = new CordisTreeStore({
    maxNodes: boot.config.maxCordisNodes,
    maxDisconnectedTrees: boot.config.maxDisconnectedCordisTrees,
  })
  const sources = new InspectorSourceRegistry(
    [networkStore, cordisTrees],
    boot.config.maxSourceFrameBytes,
    boot.config.maxSourceRecordsPerFrame,
  )
  const clientRuntime = new ClientRuntimeRouter(sources, boot.config.clientRuntimeTimeoutMs)
  const clientSources = new ClientSourceRouter(
    sources,
    boot.config.clientRuntimeTimeoutMs,
    boot.config.maxClientSourceBytes,
    boot.config.maxSourceFrameBytes,
  )
  const hostRealm = new HostInspectorRealm('Host')
  const realms = new InspectorRealmRegistry(hostRealm, clientRuntime, clientSources)
  const cordisDom = new CordisDomBackend(cordisTrees)
  const cordisReader = createCordisRuntimeTreeReader(() => cordisTrees.readTree())
  // The query router answers with the retained captures of the profiler that is started below it.
  const stallFeed: { profiler: StallProfiler | undefined } = { profiler: undefined }
  const queries = new InspectorQueryRouter(cordisReader, boot.config.maxSourceFrameBytes, () => stallFeed.profiler?.retained() ?? [])
  const unsubscribeQueries = sources.subscribeEvents((event) => {
    if (event.type === 'closed') queries.disconnect(event.source)
  })
  const hostQueries = queries.open({
    send: (frame) => { boot.hostSourcePort.postMessage(frame) },
    close: () => { boot.hostSourcePort.close() },
  })
  const hostConnection: SourceConnection = {
    kind: 'host',
    send: (frame: WorkerToSourceFrame) => {
      boot.hostSourcePort.postMessage(frame)
      if (frame.t === 'source/accepted') hostQueries.accept(frame.sourceId, frame.generation)
    },
    close: () => { boot.hostSourcePort.close() },
  }
  boot.hostSourcePort.on('message', (value: unknown) => {
    if (!hostQueries.receive(value)) sources.receive(hostConnection, value)
  })
  boot.hostSourcePort.on('close', () => {
    hostQueries.close()
    sources.disconnect(hostConnection, 'Host source disconnected')
  })
  boot.hostSourcePort.start()

  if (boot.config.stall !== null && boot.stallHeartbeat !== undefined) {
    // Stall capture is ancillary to inspection: a profiler that cannot start leaves the rest of the Inspector running.
    stallFeed.profiler = await StallProfiler.start(
      boot.config.stall, boot.stallHeartbeat, () => hostRealm.paused(), () => { queries.publishStalls() },
    ).catch((error: unknown) => {
      console.error('dsh inspector: stall profiling could not start', error)
      return undefined
    })
  }
  const endpointOwner = new InspectorEndpoint(
    boot.config,
    sources,
    network,
    realms,
    cordisDom,
    cordisReader,
    queries,
    stallFeed.profiler,
  )
  const endpoint = await endpointOwner.start().catch((error: unknown) => {
    stallFeed.profiler?.close()
    throw error
  })
  let closed: Promise<void> | undefined
  return {
    endpoint,
    close(): Promise<void> {
      closed ??= (async () => {
        await endpointOwner.close()
        stallFeed.profiler?.close()
        network.close()
        networkStore.dispose()
        cordisDom.close()
        realms.close()
        clientRuntime.close()
        clientSources.close()
        hostQueries.close()
        sources.close()
        unsubscribeQueries()
        queries.close()
        boot.hostSourcePort.close()
      })()
      return closed
    },
  }
}
