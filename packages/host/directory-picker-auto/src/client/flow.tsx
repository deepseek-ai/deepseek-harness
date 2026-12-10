/**
 * Unified Factory `directory.browser`: the single name every consumer of the
 * workspace directory flow renders. Its definition owns no picking behavior;
 * it forwards each occurrence to the provider Factory that the Host's boot
 * advertisement selected. Registered only by this package's browser half and
 * only while a usable advertisement exists.
 * @module @deepseek-ai/dsh-host-directory-picker-auto/client/flow
 */

import type { ReactNode } from 'react'
import type { FactoryComponentPropsOf, RenderFactorySlot } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the unified entry takes the hole owner's conversation contract.
import type { DirectoryFlowOwnerProps } from '@deepseek-ai/dsh-client-ui-workspace/client'

/** Provider Factory names the unified entry can forward to. */
export type DirectoryFlowSurface = 'directory.browser.web' | 'directory.browser.native'

/** Registrant face: the provider chosen from the boot advertisement. */
export interface DirectoryFlowRouting {
  /** Provider Factory this boot's backend kind selects. */
  readonly surface: DirectoryFlowSurface
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotFactoryMap {
    /**
     * Unified entry point of the workspace directory flow. Registered by the
     * adaptive directory picker's browser half only while the Host advertises
     * a usable picking backend; each occurrence forwards the owner
     * conversation to the provider Factory that backend kind selects.
     */
    'directory.browser': {
      scope: 'root'
      props: DirectoryFlowOwnerProps
      inject: DirectoryFlowRouting
    }
  }
}

/**
 * Forward one occurrence to the selected provider. Both providers declare
 * `DirectoryFlowOwnerProps` as input props; a provider definition that is
 * momentarily absent renders nothing until the renderer observes it again.
 */
function forward(
  renderFactorySlot: RenderFactorySlot,
  surface: DirectoryFlowSurface,
  owner: DirectoryFlowOwnerProps,
): ReactNode {
  switch (surface) {
    case 'directory.browser.web':
      return renderFactorySlot<'directory.browser.web'>('directory.browser.web', owner, { fallback: null })
    case 'directory.browser.native':
      return renderFactorySlot<'directory.browser.native'>('directory.browser.native', owner, { fallback: null })
  }
}

/**
 * Unified Factory definition: a renderless router.
 * @param props - owner conversation plus the injected routing decision.
 * @returns the selected provider's Factory occurrence.
 */
export function DirectoryFlow({
  renderFactorySlot, surface, open, busy, onPicked, onCancel, onError,
}: FactoryComponentPropsOf<'directory.browser'>): ReactNode {
  return forward(renderFactorySlot, surface, { open, busy, onPicked, onCancel, onError })
}
