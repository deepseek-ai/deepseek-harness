/** Bind independent disclosure state to a Chat seat's reset source. */
import { useCallback, useState, useSyncExternalStore } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { UseDisclosure } from '../contract/slots.ts'

/** The open state a user chose, valid only for the reset generation it was chosen in. */
interface DisclosureChoice {
  readonly version: number
  readonly open: boolean
}

/**
 * Own one disclosure without an external subscription.
 * @param defaultExpanded - open state before any choice in the current generation.
 * @param version - reset generation; unchanged generations retain the chosen open state.
 * @returns the open state, an explicit setter, and a toggle action.
 */
export function useDisclosure(defaultExpanded = false, version = 0): ReturnType<UseDisclosure> {
  const [choice, setChoice] = useState<DisclosureChoice | null>(null)
  const expanded = choice?.version === version ? choice.open : defaultExpanded
  const setExpanded = useCallback((open: boolean) => {
    setChoice({ version, open })
  }, [version])
  const toggle = useCallback(() => {
    setChoice(previous => ({ version, open: !(previous?.version === version ? previous.open : defaultExpanded) }))
  }, [version, defaultExpanded])
  return { expanded, setExpanded, toggle }
}

/**
 * Bind a Hook without subscribing until a component calls it.
 * @param reset - stable source whose version advances when the seat is hidden by its Turn.
 * @returns a Hook with independent open state for each invocation.
 */
export function bindDisclosure(reset: ObservableSnapshot<number>): UseDisclosure {
  const subscribe = (listener: () => void) => reset.subscribe(listener)
  const getSnapshot = () => reset.getSnapshot()
  return function useBoundDisclosure(defaultExpanded) {
    const version = useSyncExternalStore(subscribe, getSnapshot)
    return useDisclosure(defaultExpanded, version)
  }
}
