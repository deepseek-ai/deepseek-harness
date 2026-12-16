/** Persistent overlay reporting custom MCP server operation failures even after the detail editor closes. */
import type { ReactNode } from 'react'
import { IconWarningOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CustomServersFace } from './custom-servers-store.ts'

/** Failure state and dismissal shared with the custom servers controller and add-server dialog. */
export type CustomServersFailureToastFace = Pick<CustomServersFace, 'dismissFailure'> & {
  readonly hooks: Pick<CustomServersFace['hooks'], 'customServers'> & {
    readonly addServer: SnapshotStore<boolean>
  }
}

/** Overlay props bound from the custom servers registration and connectors dictionary. */
export type CustomServersFailureToastProps = PropsRuntime<'shell.overlay'>
  & PropsLocale<'connectors'>
  & InjectFace<CustomServersFailureToastFace>

/**
 * Display custom MCP server conflict or refusal errors outside any open editor's lifetime.
 * While the add-server modal is open, the modal displays the same failure inline instead.
 * @param props - custom-server failure state, modal visibility, dismissal action, and localized copy.
 * @returns the alert toast while a non-modal failure is active, or null otherwise.
 */
export function CustomServersFailureToast(props: CustomServersFailureToastProps): ReactNode {
  const { t, dismissFailure } = props
  const failure = props.useCustomServers(state => state.failure)
  const addServerOpen = props.useAddServer(open => open)
  if (failure === undefined || addServerOpen) return null
  const text = failure.kind === 'conflict' ? t('custom.conflict') : t('custom.refused', { message: failure.message })
  return (
    <Toast
      key={failure.seq}
      text={text}
      icon={<IconWarningOutlineRegular />}
      holdMs={Math.max(5000, text.length * 80)}
      actions={[{ prefix: ' ', label: t('close'), onClick: dismissFailure }]}
      onDone={dismissFailure}
    />
  )
}
