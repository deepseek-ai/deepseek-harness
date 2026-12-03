/**
 * Ordinary occupant registered into each ui-workspace directory-flow hole. It
 * knows only the unified Factory name; which provider backs that Factory is
 * decided when this package's browser half registers it.
 * @module @deepseek-ai/dsh-host-directory-picker-auto/client/outlet
 */

import type { ReactNode } from 'react'
import type { PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'

/** Props of the occupant: one hole's owner conversation plus the framework render seats. */
export type DirectoryFlowOutletProps =
  PropsRuntime<'sidebar.workspaces.directoryFlow'> & PropsRenderFactories

/**
 * Forward the hole owner's conversation to the unified Factory occurrence.
 * @param props - owner conversation and the framework `renderFactorySlot` seat.
 * @returns the unified Factory occurrence, or nothing while no selection is registered.
 */
export function DirectoryFlowOutlet({
  open, busy, onPicked, onCancel, onError, renderFactorySlot,
}: DirectoryFlowOutletProps): ReactNode {
  return renderFactorySlot('directoryPicker.flow', { open, busy, onPicked, onCancel, onError }, { fallback: null })
}
