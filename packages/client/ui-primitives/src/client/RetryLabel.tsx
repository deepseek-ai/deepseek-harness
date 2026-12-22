/** Shared retry indicator for inline notices and menu footers. */
import { StateDot } from './StateDot.tsx'
import css from './RetryLabel.module.css'

/**
 * Reserve the localized action width while the request is pending.
 * @param props - retry text and pending state.
 * @returns The action label or a centered spinner.
 */
export function RetryLabel({ label, busy }: { label: string; busy: boolean }) {
  return (
    <span className={css.retry}>
      <span aria-hidden={busy}>{label}</span>
      {busy && <StateDot state="ongoing" size={13} />}
    </span>
  )
}
