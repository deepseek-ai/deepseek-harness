/** Hand-back of a taken-over Agent terminal: the floating action, its foreground confirmation and its failure notice. */
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Button, Modal, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TerminalView } from '@deepseek-ai/dsh-api-terminal-controller/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from './locales.ts'
import css from './terminal.module.css'

/** The model's hand-back request and localized copy. */
export interface TerminalHandBackProps extends PropsLocale<'sidebarTerminal'> {
  readonly model: Pick<TerminalView, 'handBack'>
}

/**
 * Offer to return a taken-over Agent terminal to its Agent. The Host asks for confirmation when the shell does not
 * own the foreground; the changed control arrives through the view state, whose owner then stops rendering this.
 * @param props - the terminal model and translated copy.
 * @returns the action over the top-right corner of the screen, with its confirmation dialog and failure notice.
 */
export function TerminalHandBack({ model, t }: TerminalHandBackProps): ReactNode {
  const [confirming, setConfirming] = useState(false)
  const [failure, setFailure] = useState<string>()
  // One request at a time. The controls stay enabled, because a disabled button would drop keyboard focus.
  const requesting = useRef(false)
  const handBack = useCallback(async (confirmed: boolean): Promise<void> => {
    if (requesting.current) return
    requesting.current = true
    setFailure(undefined)
    try {
      setConfirming(await model.handBack(confirmed) === 'needs-confirmation')
    } catch (error: unknown) {
      setConfirming(false)
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      requesting.current = false
    }
  }, [model])
  const request = useCallback(() => { void handBack(false) }, [handBack])
  const confirm = useCallback(() => { void handBack(true) }, [handBack])
  const cancel = useCallback(() => { setConfirming(false) }, [])
  return <>
    {failure !== undefined && <p className={css.error} role="alert">{t('failed', { message: failure })}</p>}
    <div className={css.handBack}>
      <Tooltip label={t('handBack.hint')} side="bottom" delayMs={500} portal>
        <Button variant="outline" size="sm" className={css.handBackAction} onClick={request}>{t('handBack.action')}</Button>
      </Tooltip>
    </div>
    <Modal open={confirming} tone="warning" title={t('handBack.confirmTitle')} description={t('handBack.confirmBody')}
      closeLabel={t('handBack.close')} onClose={cancel}
      footer={<>
        <Button variant="outline" data-modal-autofocus onClick={cancel}>{t('handBack.cancel')}</Button>
        <Button variant="primary" onClick={confirm}>{t('handBack.action')}</Button>
      </>} />
  </>
}
