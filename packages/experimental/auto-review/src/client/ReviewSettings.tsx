/** Safe-call preference on the Auto mode plugin page. */
import { useCallback, useState, type ReactNode } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { NS } from './locales.ts'
import css from './ReviewSettings.module.css'

/** Host configuration of the `auto-review` row. */
export interface AutoReviewSettings {
  readonly safeCalls: boolean
}

/** Configuration and write access for the safe-call switch. */
export interface ReviewSettingsInjected {
  readonly hooks: {
    readonly settings: HostObservable<ConfigFormSnapshot<AutoReviewSettings>>
  }
  /** Whether the Host saved the preference. A rejected transport resolves false. */
  readonly save: (safeCalls: boolean) => Promise<boolean>
}

/** Props of the Auto mode settings section. */
export type ReviewSettingsProps = InjectFace<ReviewSettingsInjected> & PropsLocale<typeof NS>

/**
 * @param props - Live preference, save action and localized copy.
 * @returns The switch or a notice when its configuration is unavailable.
 */
export function ReviewSettings({ useSettings, save, t }: ReviewSettingsProps): ReactNode {
  const snapshot = useSettings(current => current)
  const [pending, setPending] = useState<boolean>()
  const [failed, setFailed] = useState(false)
  const changeSafeCalls = useCallback((value: boolean): void => {
    setPending(value)
    setFailed(false)
    void save(value).then((saved) => {
      setPending(undefined)
      setFailed(!saved)
    })
  }, [save])
  const settings = snapshot.value
  if (snapshot.status !== 'ready' || settings === undefined) {
    return snapshot.status === 'unavailable' ? <p className={css.hint}>{t('settings.unavailable')}</p> : null
  }
  const label = t('settings.safe.label')
  return (
    <div data-auto-review-settings="">
      {!snapshot.writable && <p className={css.hint}>{t('settings.readOnly')}</p>}
      <div className={css.row}>
        <div className={css.text}>
          <div className={css.label}>{label}</div>
          <p className={css.desc}>{t('settings.safe.hint')}</p>
          {failed && <p className={css.warn} role="alert">{t('settings.saveFailed')}</p>}
        </div>
        <Switch
          checked={pending ?? settings.safeCalls}
          label={label}
          disabled={!snapshot.writable || pending !== undefined}
          onChange={changeSafeCalls}
        />
      </div>
    </div>
  )
}
