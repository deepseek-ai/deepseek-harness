/** Public Developer tools bottom-panel tab contract. */
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'

/**
 * Root-scoped list slot declared by the Inspector bottom panel's single `shell.bottom` entry.
 *
 * Contributors register here with `ctx.slots.inject(DEVTOOLS_TAB_SLOT, () => ctx.slots.register(...))`
 * after importing this package's Client declarations for the SlotMap row. Each entry requires an
 * `id`; its optional `label` thunk is resolved on every render so it can follow the active locale.
 * The Inspector renders entries in slot ledger order after its built-in NodeJS tab, and mounts only
 * the active entry's component. A session or service is not required by the slot itself.
 */
export const DEVTOOLS_TAB_SLOT = 'devtools.bottom.tab' as const

/** Accepted key of the Developer tools bottom-panel tab list slot. */
export type DevtoolsTabSlot = typeof DEVTOOLS_TAB_SLOT

/** Composed runtime props every contributed tab component receives; add its own locale and inject faces. */
export type DevtoolsTabProps = PropsRuntime<DevtoolsTabSlot>

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** Contributed bodies of the Developer tools bottom-panel tabs, ordered by the slot ledger. */
    'devtools.bottom.tab': { kind: 'list'; scope: 'root' }
  }
}
