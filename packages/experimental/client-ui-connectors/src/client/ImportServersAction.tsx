/** The Connectors tab action that imports the MCP servers of Codex and Claude Code, with its dialog. */
import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ImportServersFace } from './import-store.ts'
import { ImportServersDialog } from './ImportServersDialog.tsx'
import css from './CustomServers.module.css'

/** Action props: the tab's view change, the dictionary, and the injected face. */
export type ImportServersActionProps = PropsRuntime<'connectors.actions'> & PropsLocale<'connectors'> & InjectFace<ImportServersFace>

/**
 * Offer the import of the MCP servers of Codex and Claude Code among the tab's actions.
 * @param props - the dictionary, the custom servers' state, and the import dialog's state and actions.
 * @returns the button, with the dialog while it is open, or null while the profile cannot keep custom servers.
 */
export function ImportServersAction(props: ImportServersActionProps): ReactNode {
  const { t, openImport, retryScan, importPicked, closeImport } = props
  const unavailable = props.useCustomServers(state => state.status === 'unavailable')
  const imports = props.useImports(state => state)
  if (unavailable) return null
  return (
    <>
      <Button variant="outline" size="sm" className={css.addServer} onClick={openImport}>{t('import.action')}</Button>
      {imports.phase === 'closed'
        ? null
        : <ImportServersDialog state={imports} t={t} onRetry={retryScan} onImport={importPicked} onClose={closeImport} />}
    </>
  )
}
