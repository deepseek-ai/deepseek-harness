/** A recoverable read failure beside the affected controls. */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Toast } from './Toast.tsx'
import { IconWarningOutlineRegular } from './icons/index.tsx'
import { Button } from './Button.tsx'
import { RetryLabel } from './RetryLabel.tsx'
import { IconChevronDownOutlineRegular } from './icons/index.tsx'
import css from './FailureNotice.module.css'

/**
 * Retain a failed read during a manual retry. The owner publishes loading synchronously and clears the message on success.
 * @param message - localized error, absent during loading and after recovery.
 * @param loading - whether the read is pending.
 * @param retry - starts another read.
 * @returns The notice message and action feedback, including one toast per failed retry.
 */
export function useRetryNotice(message: string | undefined, loading: boolean, retry: () => void) {
  const [held, setHeld] = useState<string>()
  const [elapsed, setElapsed] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (held === undefined) return
    const timer = window.setTimeout(() => { setElapsed(true) }, 400)
    return () => { window.clearTimeout(timer) }
  }, [held])
  if (held !== undefined && !loading && (elapsed || message === undefined)) {
    setHeld(undefined)
    setElapsed(false)
    setFailed(message !== undefined)
  }
  if (failed && (loading || message === undefined)) setFailed(false)
  return {
    message: message ?? held,
    retryBusy: held !== undefined || loading,
    retryFailed: failed,
    onRetry: () => {
      setFailed(false)
      setHeld(message)
      retry()
    },
  }
}

/**
 * Show a localized message and optional retry action. Expanded diagnostics follow the summary and precede the retry action.
 * @param props - message, action, announcement priority and optional diagnostic content.
 * @returns The inline notice.
 */
export function FailureNotice({ message, retryLabel, retryAriaLabel, retryDisabled, retryBusy, retryFailed, onRetry, children, role = 'alert', className, ...root }: {
  readonly message: string
  readonly retryLabel?: string | undefined
  readonly retryAriaLabel?: string
  readonly retryDisabled?: boolean
  /** Keep the button width and accessible name while the request is pending. */
  readonly retryBusy?: boolean | undefined
  /** Announce a failed manual retry once, independently of the persistent notice. */
  readonly retryFailed?: boolean | undefined
  readonly onRetry?: (() => void) | undefined
  readonly children?: ReactNode
  readonly role?: 'alert' | 'status'
  readonly className?: string | undefined
} & Readonly<Record<`data-${string}`, true>>): ReactNode {
  const [dismissed, setDismissed] = useState(false)
  const dismiss = useCallback(() => { setDismissed(true) }, [])
  if (dismissed && !retryFailed) setDismissed(false)
  const [expanded, setExpanded] = useState(false)
  return (
    <div className={className === undefined ? css.notice : `${css.notice} ${className}`} {...root}>
      {retryFailed && !dismissed && <Toast text={message} icon={<IconWarningOutlineRegular />} onDone={dismiss} />}
      <span className={css.message} role={role}>
        {children === undefined ? message : (
          <button type="button" className={css.toggle} aria-expanded={expanded} onClick={() => { setExpanded(value => !value) }}>
            {message}<IconChevronDownOutlineRegular size={12} aria-hidden="true" />
          </button>
        )}
      </span>
      {children !== undefined && <div className={css.details} hidden={!expanded}>{children}</div>}
      {retryLabel !== undefined && onRetry !== undefined && (
        <Button variant="outline" size="sm" aria-label={retryAriaLabel ?? retryLabel} aria-busy={retryBusy}
          disabled={retryDisabled || retryBusy} onClick={onRetry}>
          <RetryLabel busy={retryBusy === true} label={retryLabel} />
        </Button>
      )}
    </div>
  )
}
