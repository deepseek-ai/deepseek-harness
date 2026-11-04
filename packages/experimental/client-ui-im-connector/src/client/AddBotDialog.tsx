/**
 * The Add bot dialog: choose a platform, name the bot and its answering agent, connect it by scanning the platform's
 * QR code or with existing credentials, then see the created bot and its setup check.
 */
import { useEffect, useId, useRef, useState } from 'react'
import {
  Button, Checkbox, IconCopyOutlineRegular, IconLoadingOutlineRegular, IconRightUpOutlineRegular,
  IconWarningOutlineRegular, SegmentedControl, StateDot, Tag, useClipboardCopy,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { ImBotOptions, ImBotView } from '../types.ts'
import type { BotsActions, ProvisionNotice } from './actions.ts'
import { botPlatformName, platformName, provisionReason, scanInstruction, type Translate } from './copy.ts'
import { ChoiceCards, DialogFrame, Failure, PrimaryButton, SecondaryButton, TextField } from './DialogParts.tsx'
import { DispatchFields, dispatchDraft, dispatchOf, dispatchProblem, type DispatchDraft, type WorkspaceChoice } from './DispatchFields.tsx'
import type { ProvisionRun } from './model.ts'
import { PlatformMark } from './PlatformIcon.tsx'
import { QrCode } from './QrCode.tsx'
import { Readiness, useReadinessCheck } from './Readiness.tsx'
import css from './Dialog.module.css'

/** The dialog's steps, in order; `scan` and `credentials` are the two ways to connect. */
type Step = 'platform' | 'basics' | 'scan' | 'credentials' | 'done'

/** How the bot's application is obtained. */
type Method = 'scan' | 'credentials'

/** The Feishu / Lark product a new application lives on. */
type LarkProduct = 'feishu' | 'lark'

/** Props of {@link AddBotDialog}. */
export interface AddBotDialogProps {
  readonly t: Translate
  readonly actions: Pick<BotsActions, 'create' | 'provision' | 'check' | 'dispatchChoices'>
  /** Registered platform ids, offered in this order. */
  readonly platforms: readonly string[]
  readonly defaultDispatch: boolean
  readonly workspaces: readonly WorkspaceChoice[]
  /** Close the dialog; a running scan is cancelled first. */
  readonly onClose: () => void
}

/** The scanning step's body: the QR code with its code, instruction, link actions and waiting line, or the failure. */
function ScanBody({ t, platform, notice, error }: {
  readonly t: Translate
  readonly platform: string
  readonly notice: ProvisionNotice | undefined
  readonly error: unknown
}) {
  const url = notice?.url
  const { copied, onCopy } = useClipboardCopy(url ?? '')
  if (error !== undefined) {
    return (
      <div className={css.scan}>
        <div className={css.qrFrame}><IconWarningOutlineRegular size={28} className={css.scanWarning} /></div>
        <Failure error={error} t={t} />
      </div>
    )
  }
  if (url === undefined) {
    return (
      <div className={css.scan}>
        <div className={css.qrFrame}><StateDot state="ongoing" size={20} /></div>
        <p className={css.waitLine} role="status">{t('requesting')}</p>
      </div>
    )
  }
  return (
    <div className={css.scan}>
      <div className={css.qrFrame}><QrCode value={url} label={t('qrCode')} /></div>
      {notice?.code === undefined ? null : <p className={css.code}>{t('userCode', { code: notice.code })}</p>}
      <p className={css.instruction}>{scanInstruction(platform, t)}</p>
      <div className={css.linkActions}>
        <Button variant="outline" size="sm" className={css.linkAction} icon={<IconRightUpOutlineRegular size={14} />}
          onClick={() => { window.open(url, '_blank', 'noopener,noreferrer') }}>{t('openLink')}</Button>
        <Button variant="outline" size="sm" className={css.linkAction} icon={<IconCopyOutlineRegular size={14} />} onClick={onCopy}>
          {t(copied ? 'copied' : 'copyLink')}
        </Button>
      </div>
      <p className={css.waitLine} role="status"><IconLoadingOutlineRegular size={14} className={css.spinner} />{t('waitingConfirm')}</p>
    </div>
  )
}

/**
 * Walk the user through adding one bot. Closing the dialog, or going back from the scanning step, aborts the
 * platform's creation flow without reporting a failure.
 * @param props - the platforms, the callbacks and the close callback.
 * @returns the open dialog.
 */
export function AddBotDialog({ t, actions, platforms, defaultDispatch, workspaces, onClose }: AddBotDialogProps) {
  const productId = useId()
  const [step, setStep] = useState<Step>('platform')
  const [platform, setPlatform] = useState(platforms[0] ?? '')
  const [name, setName] = useState('')
  const [product, setProduct] = useState<LarkProduct>('feishu')
  const [method, setMethod] = useState<Method>('scan')
  const [admitOwner, setAdmitOwner] = useState(true)
  const [dispatch, setDispatch] = useState<DispatchDraft>(() => dispatchDraft(undefined, true))
  const [attempted, setAttempted] = useState(false)
  const [appId, setAppId] = useState('')
  const [secret, setSecret] = useState('')
  const [users, setUsers] = useState('')
  const [notice, setNotice] = useState<ProvisionNotice | undefined>()
  const [scanError, setScanError] = useState<unknown>()
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<unknown>()
  const [created, setCreated] = useState<ImBotView | undefined>()
  const [check, startCheck] = useReadinessCheck(actions.check)
  const run = useRef<ProvisionRun | undefined>(undefined)
  const stopScan = (): void => {
    const current = run.current
    run.current = undefined
    current?.cancel()
  }
  useEffect(() => stopScan, [])

  const platformLabel = platformName(platform, t)
  const options: ImBotOptions = platform === 'lark' ? { platform: product } : {}
  const finish = (bot: ImBotView): void => {
    setCreated(bot)
    setStep('done')
    startCheck(bot.id)
  }
  const startScan = (): void => {
    stopScan()
    setNotice(undefined)
    setScanError(undefined)
    setStep('scan')
    const started = actions.provision({
      platform, label: name.trim(), options, admitOwner,
      access: { users: [], chats: [], writable: true, dispatch: dispatchOf(dispatch) },
    }, (next) => { if (run.current === started) setNotice(next) })
    run.current = started
    started.done.then((bot) => {
      if (run.current !== started) return
      run.current = undefined
      finish(bot)
    }, (error: unknown) => {
      if (run.current !== started) return
      run.current = undefined
      setScanError(error)
    })
  }
  const submitCredentials = async (): Promise<void> => {
    setCreating(true)
    setCreateError(undefined)
    try {
      finish(await actions.create({
        platform, label: name.trim(), appId: appId.trim(), secret, options,
        access: { users: users.split(/[\s,]+/).filter(id => id !== ''), chats: [], writable: true, dispatch: dispatchOf(dispatch) },
      }))
    } catch (error) {
      setCreateError(error)
    } finally {
      setCreating(false)
    }
  }
  const close = (): void => {
    stopScan()
    onClose()
  }

  switch (step) {
    case 'platform':
      return (
        <DialogFrame title={t('addTitle')} description={t('addDescription')} closeLabel={t('close')} onClose={close}
          footer={(
            <>
              <SecondaryButton onClick={close}>{t('cancel')}</SecondaryButton>
              <PrimaryButton disabled={platform === ''} onClick={() => { setStep('basics') }}>{t('next')}</PrimaryButton>
            </>
          )}>
          <ChoiceCards label={t('platform')} value={platform} onChange={setPlatform} autofocus
            cards={platforms.map(id => ({ value: id, title: platformName(id, t), icon: <PlatformMark platform={id} size={24} /> }))} />
        </DialogFrame>
      )
    case 'basics': {
      const problem = dispatchProblem(dispatch)
      return (
        <DialogFrame title={t('basicsTitle', { platform: platformLabel })} description={t('basicsDescription')} closeLabel={t('close')}
          onClose={close}
          footer={(
            <>
              <SecondaryButton onClick={() => { setStep('platform') }}>{t('back')}</SecondaryButton>
              <PrimaryButton disabled={name.trim() === ''} onClick={() => {
                setAttempted(true)
                if (problem !== undefined) return
                if (method === 'scan') startScan()
                else setStep('credentials')
              }}>{t(method === 'scan' ? 'showQr' : 'next')}</PrimaryButton>
            </>
          )}>
          <TextField label={t('name')} value={name} onChange={setName} placeholder={t('namePlaceholder')} autofocus />
          {platform === 'lark'
            ? (
              <div className={css.field}>
                <span className={css.label}>{t('product')}</span>
                <SegmentedControl id={productId} label={t('product')} value={product} onChange={setProduct}
                  options={[{ value: 'feishu', label: t('productFeishu') }, { value: 'lark', label: t('productLark') }]} />
              </div>
            )
            : null}
          <DispatchFields t={t} draft={dispatch} onChange={setDispatch} defaultDispatch={defaultDispatch}
            loadChoices={actions.dispatchChoices} workspaces={workspaces} showProblem={attempted} />
          <section className={css.section} aria-label={t('method')}>
            <h3 className={css.sectionTitle}>{t('method')}</h3>
            <ChoiceCards label={t('method')} value={method} onChange={setMethod} cards={[
              { value: 'scan', title: t('methodScan'), description: t('methodScanDescription') },
              { value: 'credentials', title: t('methodCredentials'), description: t('methodCredentialsDescription') },
            ]} />
            {method === 'scan' ? <Checkbox label={t('admitOwner')} checked={admitOwner} onChange={setAdmitOwner} /> : null}
          </section>
        </DialogFrame>
      )
    }
    case 'scan': {
      const expired = provisionReason(scanError) === 'expired'
      return (
        <DialogFrame title={t('scanTitle')} closeLabel={t('close')} onClose={close}
          footer={(
            <>
              <SecondaryButton onClick={() => { stopScan(); setStep('basics') }}>{t('back')}</SecondaryButton>
              <PrimaryButton busy={scanError === undefined} busyLabel={t('waiting')} onClick={startScan}>
                {t(expired ? 'newCode' : 'retry')}
              </PrimaryButton>
            </>
          )}>
          <ScanBody t={t} platform={platform} notice={notice} error={scanError} />
        </DialogFrame>
      )
    }
    case 'credentials':
      return (
        <DialogFrame title={t('credentialsTitle')} description={t('credentialsDescription', { platform: platformLabel })}
          closeLabel={t('close')} onClose={close}
          footer={(
            <>
              <SecondaryButton disabled={creating} onClick={() => { setStep('basics') }}>{t('back')}</SecondaryButton>
              <PrimaryButton disabled={appId.trim() === '' || secret === ''} busy={creating} busyLabel={t('waiting')}
                onClick={() => { void submitCredentials() }}>{t('addBot')}</PrimaryButton>
            </>
          )}>
          <TextField label={t('appIdField')} value={appId} onChange={setAppId} disabled={creating} autofocus />
          <TextField label={t('secretField')} value={secret} onChange={setSecret} disabled={creating} secret />
          <TextField label={t('users')} value={users} onChange={setUsers} disabled={creating} multiline hint={t('usersHint')} />
          {createError === undefined ? null : <Failure error={createError} t={t} />}
        </DialogFrame>
      )
    case 'done': {
      /* v8 ignore next -- the done step is only entered with the created bot */
      if (created === undefined || check === undefined) return null
      return (
        <DialogFrame title={t('doneTitle')} description={t('doneDescription', { name: created.label })} closeLabel={t('close')}
          onClose={onClose} footer={<PrimaryButton onClick={onClose}>{t('done')}</PrimaryButton>}>
          <div className={css.botCard}>
            <span className={css.botTitle}>
              {created.label}
              <Tag tone="neutral" className={css.platformTag}>{botPlatformName(created, t)}</Tag>
            </span>
            <span className={css.botMeta}>{t('appIdValue', { appId: created.appId })}</span>
          </div>
          <Readiness check={check} t={t} />
        </DialogFrame>
      )
    }
  }
}
