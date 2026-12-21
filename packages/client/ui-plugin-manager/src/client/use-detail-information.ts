/** Switch detail metadata between the side rail and an information tab without remounting its controls. */
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

/** Responsive detail metadata layout returned by {@link useDetailInformation}. */
export interface DetailInformationState {
  readonly navigationRef: RefObject<HTMLDivElement | null>
  readonly compact: boolean
  readonly value: 'overview' | 'settings' | 'information'
  readonly select: (value: string) => void
}

/**
 * Track available detail width and retain the selected content tab while viewing metadata.
 * @param section The selected overview or settings section.
 * @param onSection Select an overview or settings section.
 * @returns Navigation ref, compact layout state, effective tab, and tab selection callback.
 */
export function useDetailInformation(
  section: 'overview' | 'settings',
  onSection: (section: 'overview' | 'settings') => void,
): DetailInformationState {
  const navigationRef = useRef<HTMLDivElement>(null)
  const [compact, setCompact] = useState(false)
  const [information, setInformation] = useState(false)
  useLayoutEffect(() => {
    const element = navigationRef.current
    if (!element) return
    const measure = () => {
      const width = element.getBoundingClientRect().width
      const next = width > 0 && width <= 740
      if (!next) {
        const infoTab = element.querySelector<HTMLButtonElement>('[id$="-information"]')
        if (infoTab && document.activeElement === infoTab) element.querySelector<HTMLButtonElement>(`[id$="-${section}"]`)?.focus()
        setInformation(false)
      }
      setCompact(next)
    }
    measure()
    // Non-layout renderers do not expose ResizeObserver.
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [section])
  const select = (value: string): void => {
    setInformation(value === 'information')
    if (value !== 'information') onSection(value === 'settings' ? 'settings' : 'overview')
  }
  return { navigationRef, compact, value: compact && information ? 'information' : section, select }
}
