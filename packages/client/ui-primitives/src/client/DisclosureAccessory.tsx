/** Accessory content that an ancestor supplies to the disclosure rows beneath it. */
import { createContext, useContext, type ReactNode } from 'react'
import css from './DisclosureAccessory.module.css'

const ScopedAccessory = createContext<ReactNode>(null)

/** Props for one accessory scope. */
export interface DisclosureAccessoryProviderProps {
  /**
   * Content for the accessory seat of each outermost disclosure row in `children`; null supplies none.
   * Keep the node stable while its content is unchanged, because a new node re-renders every row that
   * shows it.
   */
  readonly accessory: ReactNode
  readonly children: ReactNode
}

/**
 * Supply accessory content to the rows in a subtree without passing it through their owners.
 * `DisclosureRow` shows it in its accessory seat and supplies none to its own expanded body. A nested
 * provider replaces the enclosing content.
 * @param props - the accessory content and the subtree that receives it.
 * @returns the scoped subtree.
 */
export function DisclosureAccessoryProvider({ accessory, children }: DisclosureAccessoryProviderProps): ReactNode {
  return <ScopedAccessory.Provider value={accessory}>{children}</ScopedAccessory.Provider>
}

/**
 * Whether the nearest provider supplies accessory content. `DisclosureRow` then ends its header line
 * at the line's content, whatever that content renders.
 * @returns true inside a provider whose content is not null.
 */
export function useHasDisclosureAccessory(): boolean {
  return useContext(ScopedAccessory) !== null
}

/**
 * Seat that shows the accessory content of the nearest provider. `DisclosureRow` places one after its
 * header line. A seat whose content renders nothing, including a slot outlet with no item content,
 * takes no space.
 * @returns the seat, or null outside a provider.
 */
export function DisclosureAccessory(): ReactNode {
  const accessory = useContext(ScopedAccessory)
  if (accessory === null) return null
  return <span className={css.seat} data-disclosure-accessory="">{accessory}</span>
}
