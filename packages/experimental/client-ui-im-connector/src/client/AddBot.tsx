/** The form that adds a bot by scanning a QR code or from existing credentials. */
import { useEffect, useId, useRef, useState } from 'react'
import { Button, Checkbox, SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ImBotOptions, ImProvisionFrame } from '../types.ts'
import { AccessFields, accessOf, accessProblem, EMPTY_ACCESS, type AccessDraft } from './AccessFields.tsx'
import { Failure } from './Failure.tsx'
import { platformName, provisionReason, type Translate } from './copy.ts'
import type { ImBotsModel, ProvisionRun } from './model.ts'
import { QrCode } from './QrCode.tsx'
import css from './ImConnector.module.css'

/** How the bot's application is obtained. */
type Method = 'scan' | 'credentials'

/** The Feishu / Lark product a new application lives on. */
type LarkProduct = 'feishu' | 'lark'

/** Props of {@link AddBot}. */
export interface AddBotProps {
  readonly t: Translate
  readonly model: ImBotsModel
  /** Registered platform ids; the form offers these. */
  readonly platforms: readonly string[]
  readonly defaultDispatch: boolean
  /** Close the form, after a bot was stored or when the user cancels. */
  readonly onClose: () => void
}

type Notice = Extract<ImProvisionFrame, { kind: 'notice' }>

/**
 * Collect a new bot's platform, label, product, access and credentials, or run the platform's QR code flow.
 * @param props - the platforms, the model and the close callback.
 * @returns the form, or the QR code while a scan runs.
 */
export function AddBot({ t, model, platforms, defaultDispatch, onClose }: AddBotProps) {
  const platformId = useId(), labelId = useId(), appIdId = useId(), secretId = useId(), methodId = useId(), productId = useId()
  const [platform, setPlatform] = useState(platforms[0] ?? '')
  const [label, setLabel] = useState('')
  const [product, setProduct] = useState<LarkProduct>('feishu')
  const [method, setMethod] = useState<Method>('scan')
  const [appId, setAppId] = useState('')
  const [secret, setSecret] = useState('')
  const [admitOwner, setAdmitOwner] = useState(true)
  const [access, setAccess] = useState<AccessDraft>(EMPTY_ACCESS)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | undefined>()
  const [error, setError] = useState<unknown>()
  const run = useRef<ProvisionRun | undefined>(undefined)
  const cancelled = useRef(false)
  const wasCancelled = (): boolean => cancelled.current
  const cancel = (): void => {
    cancelled.current = true
    run.current?.cancel()
  }
  useEffect(() => cancel, [])

  const options: ImBotOptions = platform === 'lark' ? { platform: product } : {}
  const scanning = method === 'scan'
  const ready = platform !== '' && label.trim() !== '' && accessProblem(access) === undefined
    && (scanning || (appId.trim() !== '' && secret !== ''))

  const submit = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    cancelled.current = false
    try {
      if (scanning) {
        const started = model.provision(
          { platform, label: label.trim(), options, access: accessOf(access), admitOwner },
          (next) => { setNotice(next) },
        )
        run.current = started
        await started.done
      } else {
        await model.create({ platform, label: label.trim(), appId: appId.trim(), secret, options, access: accessOf(access) })
      }
      onClose()
    } catch (failure) {
      if (!wasCancelled()) setError(failure)
    } finally {
      run.current = undefined
      setBusy(false)
    }
  }

  if (busy && scanning) {
    return (
      <section className={css.add} aria-label={t('addBot')}>
        {notice?.url === undefined
          ? <p role="status">{t('waitingForCode')}</p>
          : (
            <div className={css.scan}>
              <QrCode value={notice.url} label={t('qrCode')} />
              <div className={css.scanText}>
                <p>{t('scanHint', { platform: platformName(platform, t) })}</p>
                <a href={notice.url} target="_blank" rel="noreferrer">{t('openLink')}</a>
                {notice.code !== undefined && <p>{t('userCode', { code: notice.code })}</p>}
                <small className={css.hint}>{notice.message}</small>
              </div>
            </div>
          )}
        <div className={css.actions}>
          <Button size="sm" variant="outline" onClick={cancel}>{t('cancel')}</Button>
        </div>
      </section>
    )
  }

  const expired = provisionReason(error) === 'expired'
  return (
    <section className={css.add} aria-label={t('addBot')}>
      <div className={css.field}>
        <label htmlFor={platformId}>{t('platform')}</label>
        <select id={platformId} className={css.text} value={platform} disabled={busy}
          onChange={(event) => { setPlatform(event.target.value) }}>
          {platforms.map(id => <option key={id} value={id}>{platformName(id, t)}</option>)}
        </select>
      </div>
      <div className={css.field}>
        <label htmlFor={labelId}>{t('label')}</label>
        <input id={labelId} className={css.text} value={label} disabled={busy} onChange={(event) => { setLabel(event.target.value) }} />
      </div>
      {platform === 'lark' && (
        <SegmentedControl id={productId} label={t('product')} value={product} disabled={busy} onChange={setProduct}
          options={[{ value: 'feishu', label: t('productFeishu') }, { value: 'lark', label: t('productLark') }]} />
      )}
      <SegmentedControl id={methodId} label={t('method')} value={method} disabled={busy} onChange={setMethod}
        options={[{ value: 'scan', label: t('methodScan') }, { value: 'credentials', label: t('methodCredentials') }]} />
      {scanning
        ? <Checkbox label={t('admitOwner')} checked={admitOwner} disabled={busy} onChange={setAdmitOwner} />
        : (
          <>
            <div className={css.field}>
              <label htmlFor={appIdId}>{t('appIdField')}</label>
              <input id={appIdId} className={css.text} value={appId} disabled={busy} autoComplete="off"
                onChange={(event) => { setAppId(event.target.value) }} />
            </div>
            <div className={css.field}>
              <label htmlFor={secretId}>{t('secretField')}</label>
              <input id={secretId} className={css.text} type="password" value={secret} disabled={busy} autoComplete="off"
                onChange={(event) => { setSecret(event.target.value) }} />
            </div>
          </>
        )}
      <AccessFields t={t} model={model} draft={access} onChange={setAccess} defaultDispatch={defaultDispatch} disabled={busy}
        hideUsers={scanning && admitOwner} />
      {error !== undefined && <Failure t={t} error={error} />}
      <div className={css.actions}>
        <Button size="sm" variant="primary" disabled={!ready || busy} onClick={() => { void submit() }}>
          {t(scanning ? expired ? 'newCode' : 'startScan' : 'create')}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>{t('cancel')}</Button>
      </div>
    </section>
  )
}
