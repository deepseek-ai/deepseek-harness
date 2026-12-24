/**
 * A custom MCP server's page: why it did not start, its account, form, connection test, and removal, with the risk
 * confirmation of a local command the save starts.
 */
import { useCallback, useState, type ChangeEvent, type ReactNode } from 'react'
import {
  Button, Checkbox, IconPlusOutlineRegular, IconTrashOutlineRegular, Input, Modal, RiskConfirmation, SegmentedControl, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ProbeState } from './custom-servers-store.ts'
import type { ConnectorsLocaleKey } from './locales.ts'
import {
  draftFromEntry, entryFromDraft, validateDraft, type AuthKind, type DraftRow, type ServerDraft, type Transport,
} from '../server-form.ts'
import type { CustomServerStatus } from '../types.ts'
import css from './CustomServers.module.css'

type T = Translate<ConnectorsLocaleKey>

function probeText(probe: ProbeState, t: T): string {
  switch (probe.status) {
    case 'running': return t('custom.probing')
    case 'passed': return t('custom.probePassed', { count: String(probe.tools) })
    case 'failed': return t('custom.probeFailed', { message: probe.message })
  }
}

/**
 * Keys that stay with the rows of an editable list while rows are added or removed. `add` and `remove` change the list
 * and its keys together; the only other change of the list's length is a saved draft that reads back with fewer rows,
 * whose rows take the first keys.
 */
function useRowKeys<Row>(rows: readonly Row[], onChange: (rows: readonly Row[]) => void): {
  readonly keys: readonly number[]
  readonly add: (row: Row) => void
  readonly remove: (index: number) => void
} {
  const [state, setState] = useState(() => ({ next: rows.length, keys: rows.map((_, index) => index) }))
  const add = useCallback((row: Row): void => {
    setState(({ next, keys }) => ({ next: next + 1, keys: [...keys, next] }))
    onChange([...rows, row])
  }, [onChange, rows])
  return {
    keys: state.keys,
    add,
    remove: (index) => {
      setState(({ next, keys }) => ({ next, keys: keys.filter((_, at) => at !== index) }))
      onChange(rows.filter((_, at) => at !== index))
    },
  }
}

/** One key/value row of a secret list, bound to the index it edits and removes. */
function RowEntry({ index, row, t, onUpdate, onRemove }: {
  readonly index: number
  readonly row: DraftRow
  readonly t: T
  readonly onUpdate: (index: number, change: Partial<DraftRow>) => void
  readonly onRemove: (index: number) => void
}) {
  const editKey = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    onUpdate(index, { key: event.target.value })
  }, [index, onUpdate])
  const editValue = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    onUpdate(index, { value: event.target.value })
  }, [index, onUpdate])
  const editSecret = useCallback((secret: boolean): void => {
    onUpdate(index, { secret, value: '', ref: undefined })
  }, [index, onUpdate])
  const remove = useCallback((): void => { onRemove(index) }, [index, onRemove])
  return (
    <div className={css.row}>
      <Input aria-label={t('form.rowKey')} placeholder={t('form.rowKey')} value={row.key} onChange={editKey} />
      <Input aria-label={t('form.rowValue')} type={row.secret ? 'password' : 'text'} value={row.value}
        placeholder={row.secret && row.ref !== undefined ? t('form.storedSecret') : t('form.rowValue')}
        onChange={editValue} />
      <Checkbox checked={row.secret} label={t('form.rowSecret')} onChange={editSecret} />
      <Button variant="ghost" size="sm" aria-label={t('form.removeRow')} onClick={remove}>×</Button>
    </div>
  )
}

/** One argument row, bound to the index it edits and removes. */
function ArgEntry({ index, arg, args, t, onChange, onRemove }: {
  readonly index: number
  readonly arg: string
  readonly args: readonly string[]
  readonly t: T
  readonly onChange: (args: readonly string[]) => void
  readonly onRemove: (index: number) => void
}) {
  const edit = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    onChange(args.map((value, at) => at === index ? event.target.value : value))
  }, [args, index, onChange])
  const remove = useCallback((): void => { onRemove(index) }, [index, onRemove])
  return (
    <div className={css.argRow}>
      <Input aria-label={t('form.argLabel', { index: String(index + 1) })} value={arg} onChange={edit} />
      <Button variant="ghost" size="sm" aria-label={t('form.removeRow')} onClick={remove}>×</Button>
    </div>
  )
}

/** One labelled draft field; its own component keeps the change handler stable. */
function Field({ label, value, disabled, type, placeholder, onChange }: {
  readonly label: string
  readonly value: string
  readonly disabled?: boolean | undefined
  readonly type?: string | undefined
  readonly placeholder?: string | undefined
  readonly onChange: (value: string) => void
}) {
  const edit = useCallback((event: ChangeEvent<HTMLInputElement>): void => { onChange(event.target.value) }, [onChange])
  return (
    <label className={css.field}>
      <span className={css.label}>{label}</span>
      <Input value={value} onChange={edit} disabled={disabled} type={type} placeholder={placeholder} />
    </label>
  )
}

function Rows({ label, addLabel, rows, t, onChange }: {
  readonly label: string
  readonly addLabel: string
  readonly rows: readonly DraftRow[]
  readonly t: T
  readonly onChange: (rows: readonly DraftRow[]) => void
}): ReactNode {
  const { keys, add, remove } = useRowKeys(rows, onChange)
  const update = useCallback((index: number, change: Partial<DraftRow>): void => {
    onChange(rows.map((row, at) => at === index ? { ...row, ...change } : row))
  }, [onChange, rows])
  const addRow = useCallback((): void => { add({ key: '', value: '', secret: false }) }, [add])
  return (
    <fieldset className={css.rows}>
      <legend className={css.label}>{label}</legend>
      {rows.map((row, index) => (
        <RowEntry key={keys[index]} index={index} row={row} t={t} onUpdate={update} onRemove={remove} />
      ))}
      <Button variant="ghost" size="sm" className={css.add} icon={<IconPlusOutlineRegular size={13} />}
        onClick={addRow}>
        {addLabel}
      </Button>
    </fieldset>
  )
}

function Args({ args, t, onChange }: {
  readonly args: readonly string[]
  readonly t: T
  readonly onChange: (args: readonly string[]) => void
}): ReactNode {
  const { keys, add, remove } = useRowKeys(args, onChange)
  const addArg = useCallback((): void => { add('') }, [add])
  return (
    <fieldset className={css.rows}>
      <legend className={css.label}>{t('form.args')}</legend>
      {args.map((arg, index) => (
        <ArgEntry key={keys[index]} index={index} arg={arg} args={args} t={t} onChange={onChange} onRemove={remove} />
      ))}
      <Button variant="ghost" size="sm" className={css.add} icon={<IconPlusOutlineRegular size={13} />} onClick={addArg}>
        {t('form.addArg')}
      </Button>
    </fieldset>
  )
}

/** The local command's inputs: the command, its arguments, environment, and working directory. */
function StdioFields({ draft, t, onCommand, onArgs, onEnv, onCwd }: {
  readonly draft: ServerDraft
  readonly t: T
  readonly onCommand: (value: string) => void
  readonly onArgs: (args: readonly string[]) => void
  readonly onEnv: (env: readonly DraftRow[]) => void
  readonly onCwd: (value: string) => void
}) {
  return (
    <>
      <Field label={t('form.command')} value={draft.command} onChange={onCommand} />
      <Args args={draft.args} t={t} onChange={onArgs} />
      <Rows label={t('form.env')} addLabel={t('form.addEnv')} rows={draft.env} t={t} onChange={onEnv} />
      <Field label={t('form.cwd')} value={draft.cwd} onChange={onCwd} />
    </>
  )
}

/** The remote transport's inputs: the URL, the authentication choice and its fields, and the headers. */
function HttpFields({ draft, t, authId, onUrl, onAuth, onToken, onClientId, onScope, onHeaders }: {
  readonly draft: ServerDraft
  readonly t: T
  readonly authId: string
  readonly onUrl: (value: string) => void
  readonly onAuth: (auth: AuthKind) => void
  readonly onToken: (value: string) => void
  readonly onClientId: (value: string) => void
  readonly onScope: (value: string) => void
  readonly onHeaders: (headers: readonly DraftRow[]) => void
}) {
  const tokenPlaceholder = draft.tokenRef === undefined ? undefined : t('form.storedSecret')
  return (
    <>
      <Field label={t('form.url')} value={draft.url} placeholder={t('form.urlPlaceholder')} onChange={onUrl} />
      <div className={css.field}>
        <span className={css.label}>{t('form.auth')}</span>
        <SegmentedControl<AuthKind> id={authId} className={css.segments} label={t('form.auth')} value={draft.auth}
          options={[{ value: 'none', label: t('form.authNone') }, { value: 'token', label: t('form.authToken') }, { value: 'oauth', label: t('form.authOAuth') }]}
          onChange={onAuth} />
      </div>
      {draft.auth === 'token'
        ? <Field label={t('form.token')} value={draft.token} type="password" placeholder={tokenPlaceholder} onChange={onToken} />
        : null}
      {draft.auth === 'oauth'
        ? (
          <>
            <Field label={t('form.clientId')} value={draft.clientId} onChange={onClientId} />
            <Field label={t('form.scope')} value={draft.scope} onChange={onScope} />
          </>
        )
        : null}
      <Rows label={t('form.headers')} addLabel={t('form.addHeader')} rows={draft.headers} t={t} onChange={onHeaders} />
    </>
  )
}

/**
 * Edit a draft on the server's page; problems show after the first save attempt. A save starts a new server and a
 * server that is switched on, so saving a local command asks for the risk confirmation unless the server is switched
 * off. A successful save replaces the draft it saved with that draft as its entry reads: without the secret values
 * entered, which the entry holds as references. The connection test reads the saved entry, so it waits until the draft
 * has no changes. The removal asks first.
 * @param props - the initial draft, the saved server's status and entry (undefined for a new server), the other
 * servers' names, whether a save runs, the saved server's account section and latest test, and the callbacks; only a
 * server that is on has a test, and a new or inherited one has no removal. `onSave` resolves to whether the draft was
 * saved.
 * @returns the page and its confirmations.
 */
export function ServerDetail({ initial, status, entry, taken, saving, t, account, probe, onProbe, onDelete, onSave,
  idPrefix = 'connectors-server', hideTitle = false }: {
  readonly initial: ServerDraft
  readonly status: CustomServerStatus | undefined
  readonly entry: Readonly<Record<string, JsonValue>> | undefined
  readonly taken: readonly string[]
  readonly saving: boolean
  readonly t: T
  readonly account: ReactNode
  readonly probe: ProbeState | undefined
  readonly onProbe: (() => void) | undefined
  readonly onDelete: (() => void) | undefined
  readonly onSave: (draft: ServerDraft) => Promise<boolean>
  /** Unique controls when creation overlays an existing editor. */
  readonly idPrefix?: string
  /** The enclosing dialog supplies the creation heading. */
  readonly hideTitle?: boolean
}): ReactNode {
  const [draft, setDraft] = useState(initial)
  const [submitted, setSubmitted] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const [removing, setRemoving] = useState(false)
  const isNew = status === undefined
  const problems = validateDraft(draft, taken, entry)
  const changed = JSON.stringify(draft) !== JSON.stringify(initial)
  const result = probe === undefined ? undefined : probeText(probe, t)
  const set = useCallback((change: Partial<ServerDraft>): void => { setDraft({ ...draft, ...change }) }, [draft])
  const save = useCallback((): void => {
    void onSave(draft).then((saved) => {
      if (!saved) return
      // The Host wrote this entry. A draft edited while the save ran keeps its edits.
      const written = draftFromEntry(draft.name, entryFromDraft(draft, entry).entry)
      setDraft(current => current === draft ? written : current)
    })
  }, [draft, entry, onSave])
  const submit = useCallback((): void => {
    setSubmitted(true)
    if (problems.length > 0) return
    if (draft.transport === 'stdio' && status?.state !== 'off') {
      setAcknowledged(false)
      setConfirming(true)
      return
    }
    save()
  }, [draft, problems, save, status])
  const setTransport = useCallback((transport: Transport): void => { set({ transport }) }, [set])
  const startRemoval = useCallback((): void => { setRemoving(true) }, [])
  const cancelConfirm = useCallback((): void => { setConfirming(false) }, [])
  const confirmSave = useCallback((): void => {
    setConfirming(false)
    save()
  }, [save])
  const dismissRemoval = useCallback((): void => { setRemoving(false) }, [])
  const editName = useCallback((name: string): void => { set({ name }) }, [set])
  const editCommand = useCallback((command: string): void => { set({ command }) }, [set])
  const editCwd = useCallback((cwd: string): void => { set({ cwd }) }, [set])
  const editUrl = useCallback((url: string): void => { set({ url }) }, [set])
  const editToken = useCallback((token: string): void => { set({ token }) }, [set])
  const editClientId = useCallback((clientId: string): void => { set({ clientId }) }, [set])
  const editScope = useCallback((scope: string): void => { set({ scope }) }, [set])
  const editArgs = useCallback((args: readonly string[]): void => { set({ args }) }, [set])
  const editEnv = useCallback((env: readonly DraftRow[]): void => { set({ env }) }, [set])
  const editHeaders = useCallback((headers: readonly DraftRow[]): void => { set({ headers }) }, [set])
  const setAuth = useCallback((auth: AuthKind): void => { set({ auth }) }, [set])
  const confirmRemoval = useCallback((): void => {
    /* v8 ignore next -- the removal dialog renders only when the caller supplies the delete operation */
    if (onDelete === undefined) return
    setRemoving(false)
    onDelete()
  }, [onDelete])
  return (
    <div className={css.detail} data-custom-server-page={isNew ? '' : initial.name}>
      {!hideTitle && <h3 className={css.detailTitle}>{isNew ? t('form.addTitle') : t('form.editTitle', { name: initial.name })}</h3>}
      {status?.state === 'failed' ? <p className={css.failure}>{t('custom.failed', { message: status.error })}</p> : null}
      {account}
      <div className={css.form}>
        <Field label={t('form.name')} value={draft.name} disabled={!isNew} onChange={editName} />
        <div className={css.field}>
          <span className={css.label}>{t('form.transport')}</span>
          <SegmentedControl<Transport> id={`${idPrefix}-transport`} className={css.segments} label={t('form.transport')}
            value={draft.transport} options={[{ value: 'stdio', label: t('form.stdio') }, { value: 'streamable-http', label: t('form.remote') }]}
            onChange={setTransport} />
        </div>
        {draft.transport === 'stdio'
          ? <StdioFields draft={draft} t={t} onCommand={editCommand} onArgs={editArgs} onEnv={editEnv} onCwd={editCwd} />
          : (
            <HttpFields draft={draft} t={t} authId={`${idPrefix}-auth`} onUrl={editUrl} onAuth={setAuth} onToken={editToken}
              onClientId={editClientId} onScope={editScope} onHeaders={editHeaders} />
          )}
        {submitted && problems.length > 0
          ? <ul className={css.problems} role="alert">{problems.map(problem => <li key={problem}>{t(`problem.${problem}`)}</li>)}</ul>
          : null}
      </div>
      <div className={css.footer}>
        {onDelete === undefined
          ? null
          : (
            <Tooltip label={t('custom.remove')} side="top" delayMs={500} focusDelayMs={500} portal>
              <Button variant="outline" className={`${css.footerAction} ${css.iconAction} ${css.danger}`} aria-label={t('custom.remove')}
                icon={<IconTrashOutlineRegular size={14} />} onClick={startRemoval}>
                <span className={css.footerLabel}>{t('custom.remove')}</span>
              </Button>
            </Tooltip>
          )}
        <div className={css.footerEnd}>
          {result === undefined
            ? null
            : (
              <Tooltip label={result} side="top" delayMs={200} maxWidth={320} portal onlyWhenClipped openOnClick>
                <span className={css.probe}>{result}</span>
              </Tooltip>
            )}
          {onProbe === undefined
            ? null
            : (
              <Button variant="outline" className={css.footerAction} aria-label={t('custom.probe')}
                disabled={changed || probe?.status === 'running'} onClick={onProbe}>
                <span className={css.footerLabel}>{t('custom.probe')}</span>
                <span className={css.footerShortLabel}>{t('custom.probeShort')}</span>
              </Button>
            )}
          <Button variant="primary" className={css.footerAction} disabled={saving} onClick={submit}>{t('form.save')}</Button>
        </div>
      </div>
      <RiskConfirmation open={confirming} title={t('stdio.title')} description={t('stdio.body', { command: draft.command.trim() })}
        acknowledgeLabel={t('stdio.acknowledge')} cancelLabel={t('form.cancel')} closeLabel={t('close')} confirmLabel={t('stdio.confirm')}
        acknowledged={acknowledged} onAcknowledgedChange={setAcknowledged} onCancel={cancelConfirm}
        onConfirm={confirmSave} />
      {onDelete === undefined || !removing
        ? null
        : (
          <Modal open title={t('custom.removeTitle', { name: initial.name })} closeLabel={t('close')} onClose={dismissRemoval}
            footer={<>
              <Button variant="ghost" onClick={dismissRemoval}>{t('form.cancel')}</Button>
              <Button variant="primary" className={css.dangerButton} data-modal-autofocus
                onClick={confirmRemoval}>
                {t('custom.remove')}
              </Button>
            </>}>
            <p>{t('custom.removeBody')}</p>
          </Modal>
        )}
    </div>
  )
}
