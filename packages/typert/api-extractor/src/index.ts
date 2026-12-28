/** Build-time source evidence extraction over the TypeRT Generator's compiler faces. */
import { WorkspaceTypertGenerator } from '@deepseek-ai/dsh-typert-generator'
import { apiProjection } from './source-facts.ts'
import { apiGraph } from './api-graph.ts'
import type { SourceApiMap, SourceRemoteBinding } from './source-evidence.ts'

/**
 * Extract source evidence without running the checkout or constructing a separate compiler.
 * Unmapped entry points may remain unresolved; this informational graph does not enforce source-import stability.
 * @param root - analyzed checkout.
 * @returns both faces and explicit Remote associations from their generated member origins.
 */
export function extractApiEvidence(root: string): SourceApiMap {
  const generator = new WorkspaceTypertGenerator(root, { checkDiagnostics: false, rejectBuildOutputs: false })
  const { host, client, remotes } = generator.analyzeSources(apiProjection)
  const remote: SourceRemoteBinding[] = remotes.mapProxies((proxy, { handler, invocation }) => ({
    proxy: proxy.id, ...(handler ? { handler: handler.id } : {}),
    invocation: invocation.id, namespace: invocation.namespace, method: invocation.method, host: invocation.location,
    ...(invocation.mode === 'stream' ? { stream: true as const } : {}),
  }))
  return { faces: [host, client].flatMap(face => face ? [apiGraph(face, remote)] : []), remote }
}

export type * from './source-evidence.ts'
export { readOfficialAssembly } from './official-assembly.ts'
export { buildAssemblyRecipe, readAssemblyLoader, readBundleDefinition } from './assembly.ts'
export { API_EVIDENCE_VERSION, PreviewSnapshot, type PreviewSnapshotInput } from './files.ts'
