/** Independent overlay for importing MCP servers of other coding tools. */
import type { ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ImportServersFace } from './import-store.ts'
import { ImportServersDialog } from './ImportServersDialog.tsx'

/** Import overlay stays available independently of the selected server editor. */
export type ImportServersOverlayProps = PropsRuntime<'shell.overlay'> & PropsLocale<'connectors'> & InjectFace<ImportServersFace>

/**
 * Show the existing import flow without replacing the selected detail.
 * @param props - import state, copy, and scan/import/dismiss actions.
 * @returns the import dialog while open and available.
 */
export function ImportServersOverlay(props: ImportServersOverlayProps): ReactNode {
  const { t, retryScan, importPicked, closeImport } = props
  const unavailable = props.useCustomServers(state => state.status === 'unavailable')
  const imports = props.useImports(state => state)
  if (unavailable || imports.phase === 'closed') return null
  return <ImportServersDialog state={imports} t={t} onRetry={retryScan} onImport={importPicked} onClose={closeImport} />
}
