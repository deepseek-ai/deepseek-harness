/** The readiness of one bot's platform application, as the done step and the Check setup dialog show it. */
import { useEffect, useRef, useState } from 'react'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ImBotId, ImBotReadinessView } from '../types.ts'
import { failureText, isAwaitingIssue, issueText, type Translate } from './copy.ts'
import css from './Dialog.module.css'

/** One readiness check as a dialog holds it. */
export type ReadinessCheck =
  | { readonly kind: 'checking' }
  | { readonly kind: 'done'; readonly readiness: ImBotReadinessView }
  | { readonly kind: 'failed'; readonly error: unknown }

/**
 * Run readiness checks for a dialog: each start supersedes the previous check, and unmounting aborts the running one.
 * @param check - the page's check callback.
 * @returns the latest check, or undefined before the first start, and the function that starts one.
 */
export function useReadinessCheck(
  check: (id: ImBotId, signal: AbortSignal) => Promise<ImBotReadinessView>,
): readonly [ReadinessCheck | undefined, (id: ImBotId) => void] {
  const [state, setState] = useState<ReadinessCheck | undefined>()
  const running = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => { running.current?.abort() }, [])
  const start = (id: ImBotId): void => {
    running.current?.abort()
    const controller = new AbortController()
    running.current = controller
    setState({ kind: 'checking' })
    check(id, controller.signal).then(
      (readiness) => { if (!controller.signal.aborted) setState({ kind: 'done', readiness }) },
      (error: unknown) => { if (!controller.signal.aborted) setState({ kind: 'failed', error }) },
    )
  }
  return [state, start]
}

/**
 * Render one readiness check: checking, ready, the issues with their fix links, or why it could not be checked. Issues
 * that all wait on an approval are headed as waiting.
 * @param props.check - the check.
 * @param props.t - the page's translator.
 * @returns the readiness block.
 */
export function Readiness({ check, t }: { readonly check: ReadinessCheck; readonly t: Translate }) {
  switch (check.kind) {
    case 'checking':
      return <p className={css.readinessLine} role="status"><StateDot state="ongoing" />{t('checking')}</p>
    case 'failed':
      return <p className={css.readinessLine} role="status"><StateDot state="warning" />{t('readinessUnknown', { error: failureText(check.error, t).summary })}</p>
    case 'done': {
      const { readiness } = check
      if (readiness.kind === 'ready') return <p className={css.readinessLine} role="status"><StateDot state="done" />{t('ready')}</p>
      if (readiness.kind === 'unknown') {
        return <p className={css.readinessLine} role="status"><StateDot state="warning" />{t('readinessUnknown', { error: readiness.error })}</p>
      }
      // Issues that only wait on an approval are headed as waiting, not as changes the app still needs.
      const awaiting = readiness.issues.every(isAwaitingIssue)
      return (
        <div className={css.readiness}>
          <p className={css.readinessLine} role="status">
            <StateDot state={awaiting ? 'ongoing' : 'warning'} />{t(awaiting ? 'awaitingApproval' : 'issues')}
          </p>
          <ul className={css.issues} aria-label={t('issues')}>
            {readiness.issues.map((issue) => {
              const linkLabel = t(isAwaitingIssue(issue) ? 'viewOnPlatform' : 'resolve')
              return (
                <li key={issue.code} className={css.issue}>
                  <span>{issueText(issue, t)}</span>
                  {issue.items !== undefined && issue.items.length > 0 ? <span className={css.issueItems}>{issue.items.join(', ')}</span> : null}
                  {issue.url === undefined ? null : <a className={css.issueLink} href={issue.url} target="_blank" rel="noreferrer">{linkLabel}</a>}
                </li>
              )
            })}
          </ul>
        </div>
      )
    }
  }
}
