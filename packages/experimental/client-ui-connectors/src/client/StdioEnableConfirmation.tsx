/** Shell overlay confirmation shown before enabling a local-command MCP server from the sidebar switch. */
import { useState, type ReactNode } from 'react'
import { RiskConfirmation } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CustomServer, CustomServersFace } from './custom-servers-store.ts'

/** Overlay props: the dictionary and the custom servers face. */
export type StdioEnableConfirmationProps = PropsRuntime<'shell.overlay'> & PropsLocale<'connectors'> & InjectFace<CustomServersFace>

function commandSummary(server: CustomServer): string {
  const command = server.raw?.transport === 'stdio' ? server.raw.command : undefined
  return typeof command === 'string' ? command : ''
}

function ConfirmDialog({ server, t, onCancel, onConfirm }: {
  readonly server: CustomServer
  readonly t: StdioEnableConfirmationProps['t']
  readonly onCancel: () => void
  readonly onConfirm: () => void
}): ReactNode {
  const [acknowledged, setAcknowledged] = useState(false)
  return (
    <RiskConfirmation
      open
      title={t('stdio.title')}
      description={t('stdio.enableBody', { command: commandSummary(server) })}
      acknowledgeLabel={t('stdio.acknowledge')}
      cancelLabel={t('form.cancel')}
      closeLabel={t('close')}
      confirmLabel={t('stdio.enableConfirm')}
      acknowledged={acknowledged}
      onAcknowledgedChange={setAcknowledged}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  )
}

/**
 * Render the local-command enable confirmation whenever a sidebar switch requests starting a stdio server.
 * @param props - the dictionary and the custom servers face.
 * @returns the confirmation modal, or null while no confirmation is pending.
 */
export function StdioEnableConfirmation(props: StdioEnableConfirmationProps): ReactNode {
  const pending = props.useCustomServers(state => state.pendingEnable)
  if (pending === null) return null
  return (
    <ConfirmDialog
      key={pending.id}
      server={pending}
      t={props.t}
      onCancel={props.cancelEnable}
      onConfirm={props.confirmEnable}
    />
  )
}
