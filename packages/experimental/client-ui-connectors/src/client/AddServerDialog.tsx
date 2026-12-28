/** New MCP server form; existing server editors stay mounted behind this overlay. */
import { useCallback, type ReactNode } from 'react'
import { Modal, Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CustomServersFace } from './custom-servers-store.ts'
import { ServerDetail } from './ServerDetail.tsx'
import { emptyDraft, type ServerDraft } from '../server-form.ts'
import css from './CustomServers.module.css'

/** Creation state and actions owned by the Connectors registration. */
export interface AddServerDialogFace extends CustomServersFace {
  hooks: CustomServersFace['hooks'] & { addServer: SnapshotStore<boolean> }
  /** Close creation unless its save is running. */
  closeAdd: () => void
  /** Close creation and open the saved server's existing editor. */
  added: (name: string) => void
}

/** Overlay props derived from its registration. */
export type AddServerDialogProps = PropsRuntime<'shell.overlay'> & PropsLocale<'connectors'> & InjectFace<AddServerDialogFace>

/**
 * Reuse the complete server form for creation, retaining failed drafts until saved or dismissed.
 * @param props - creation visibility, custom-server state, localized copy and save/navigation actions.
 * @returns the creation dialog while open and available.
 */
export function AddServerDialog(props: AddServerDialogProps): ReactNode {
  const { t, save, closeAdd, added, retry, dismissFailure } = props
  const open = props.useAddServer(value => value)
  const state = props.useCustomServers(value => value)
  const onSave = useCallback(async (draft: ServerDraft): Promise<boolean> => {
    const saved = await save(draft)
    if (saved) added(draft.name.trim())
    return saved
  }, [save, added])
  if (!open || state.status === 'unavailable') return null
  return (
    <Modal open title={t('form.addTitle')} closeLabel={t('close')} onClose={closeAdd}
      className={css.addDialog as string} contentClassName={css.addDialogContent as string}>
      {state.status === 'error'
        ? <p className={css.notice} role="alert">{t('custom.loadFailed')}<Button variant="ghost" size="sm" onClick={retry}>{t('retry')}</Button></p>
        : null}
      {state.failure !== undefined && (
        <p className={css.notice} role="alert">
          {state.failure.kind === 'conflict' ? t('custom.conflict') : t('custom.refused', { message: state.failure.message })}
          <Button variant="ghost" size="sm" onClick={dismissFailure}>{t('close')}</Button>
        </p>
      )}
      <ServerDetail initial={emptyDraft()} status={undefined} entry={undefined}
        taken={state.servers.map(server => server.name)} saving={state.saving} t={t}
        account={null} probe={undefined} onProbe={undefined} onDelete={undefined} onSave={onSave}
        idPrefix="connectors-add-server" hideTitle />
    </Modal>
  )
}
