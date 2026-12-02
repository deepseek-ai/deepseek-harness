/** The time that relative times such as "5 minutes ago" are counted from, read again as they change. */

import { useEffect, useState } from 'react'

/** Relative times name minutes at their finest. */
const MINUTE_MS = 60_000

/**
 * Read the current time when the component mounts and once a minute while it stays mounted.
 * @returns epoch milliseconds of the latest reading.
 */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()) }, MINUTE_MS)
    return () => { clearInterval(timer) }
  }, [])
  return now
}
