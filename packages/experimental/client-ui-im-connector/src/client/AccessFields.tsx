/** Editable access of a bot: admitted users and chats, publishing, and its dispatcher session. */
import { useEffect, useId, useState } from 'react'
import { Checkbox } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ImBotAccessView } from '../types.ts'
import type { Translate } from './copy.ts'
import type { DispatchChoices, DispatchOption, ImBotsModel } from './model.ts'
import css from './ImConnector.module.css'

/** Access as the form holds it: id lists as typed text and the dispatcher fields as strings. */
export interface AccessDraft {
  readonly users: string
  readonly chats: string
  readonly writable: boolean
  /** Whether the bot has its own dispatcher session. */
  readonly dispatch: boolean
  readonly agentPreset: string
  readonly provider: string
  readonly model: string
  readonly cwd: string
}

/** Why a draft cannot be saved. */
export type AccessProblem = 'dispatchIncomplete' | 'cwdRelative'

/**
 * Draft of a stored access.
 * @param access - the bot's access.
 * @returns the form fields, one id per line.
 */
export function accessDraft(access: ImBotAccessView): AccessDraft {
  const { dispatch } = access
  return {
    users: access.users.join('\n'), chats: access.chats.join('\n'), writable: access.writable,
    dispatch: dispatch !== undefined, agentPreset: dispatch?.agentPreset ?? '', provider: dispatch?.provider ?? '',
    model: dispatch?.model ?? '', cwd: dispatch?.cwd ?? '',
  }
}

/** The draft of a new bot: no admitted ids, publishing allowed, no dispatcher. */
export const EMPTY_ACCESS: AccessDraft = accessDraft({ chats: [], users: [], writable: true })

function ids(text: string): string[] {
  return text.split(/[\s,]+/).filter(id => id !== '')
}

/**
 * Whether a path is absolute on a POSIX or Windows Host.
 * @param path - the typed directory.
 * @returns true for `/…`, `C:\…`, `C:/…` and `\\…` paths.
 */
export function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\')
}

/**
 * Check a draft before it is sent.
 * @param draft - the form fields.
 * @returns the first problem, or undefined when the draft can be saved.
 */
export function accessProblem(draft: AccessDraft): AccessProblem | undefined {
  if (!draft.dispatch) return undefined
  if ([draft.agentPreset, draft.provider, draft.model, draft.cwd].some(value => value.trim() === '')) return 'dispatchIncomplete'
  return isAbsolutePath(draft.cwd.trim()) ? undefined : 'cwdRelative'
}

/**
 * Access of a valid draft as the Remote takes it.
 * @param draft - a draft without a problem.
 * @returns the access, ids split on whitespace and commas.
 */
export function accessOf(draft: AccessDraft): ImBotAccessView {
  return {
    users: ids(draft.users), chats: ids(draft.chats), writable: draft.writable,
    ...draft.dispatch ? {
      dispatch: {
        agentPreset: draft.agentPreset.trim(), provider: draft.provider.trim(), model: draft.model.trim(), cwd: draft.cwd.trim(),
      },
    } : {},
  }
}

/** Props of {@link AccessFields}. */
export interface AccessFieldsProps {
  readonly t: Translate
  readonly model: ImBotsModel
  readonly draft: AccessDraft
  readonly onChange: (draft: AccessDraft) => void
  /** Whether the IM host has a default dispatcher for bots without their own. */
  readonly defaultDispatch: boolean
  readonly disabled: boolean
  /** Hide the user list, e.g. while the scanning user is admitted instead. */
  readonly hideUsers?: boolean | undefined
}

/** One dispatcher field: a list when the Host reported one, otherwise typed text. */
function ChoiceField({ label, choose, value, options, disabled, onChange }: {
  readonly label: string
  /** Text of the empty choice. */
  readonly choose: string
  readonly value: string
  readonly options: readonly DispatchOption[] | undefined
  readonly disabled: boolean
  readonly onChange: (value: string) => void
}) {
  const id = useId()
  return (
    <div className={css.field}>
      <label htmlFor={id}>{label}</label>
      {options === undefined
        ? <input id={id} className={css.text} value={value} disabled={disabled} onChange={(event) => { onChange(event.target.value) }} />
        : (
          <select id={id} className={css.text} value={value} disabled={disabled} onChange={(event) => { onChange(event.target.value) }}>
            <option value="" disabled>{choose}</option>
            {value !== '' && !options.some(option => option.id === value) && <option value={value}>{value}</option>}
            {options.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
          </select>
        )}
    </div>
  )
}

/**
 * Edit the admitted users and chats, publishing, and the dispatcher session of one bot.
 * @param props - the draft, its change callback and the dispatcher choices' source.
 * @returns the access fields.
 */
export function AccessFields({ t, model, draft, onChange, defaultDispatch, disabled, hideUsers }: AccessFieldsProps) {
  const usersId = useId(), chatsId = useId(), cwdId = useId()
  const [choices, setChoices] = useState<DispatchChoices | undefined>()
  useEffect(() => {
    if (!draft.dispatch || choices !== undefined) return
    let current = true
    void model.dispatchChoices().then((value) => { if (current) setChoices(value) })
    return () => { current = false }
  }, [model, draft.dispatch, choices])
  const set = (patch: Partial<AccessDraft>): void => { onChange({ ...draft, ...patch }) }
  const provider = choices?.providers?.find(candidate => candidate.id === draft.provider)
  const problem = accessProblem(draft)
  const open = draft.users.trim() === '' && draft.chats.trim() === '' && hideUsers !== true
  return (
    <div className={css.fields}>
      {hideUsers !== true && (
        <div className={css.field}>
          <label htmlFor={usersId}>{t('users')}</label>
          <textarea id={usersId} className={css.text} rows={2} value={draft.users} disabled={disabled}
            onChange={(event) => { set({ users: event.target.value }) }} />
          <small className={css.hint}>{t('usersHint')}</small>
        </div>
      )}
      <div className={css.field}>
        <label htmlFor={chatsId}>{t('chats')}</label>
        <textarea id={chatsId} className={css.text} rows={2} value={draft.chats} disabled={disabled}
          onChange={(event) => { set({ chats: event.target.value }) }} />
        <small className={css.hint}>{t('chatsHint')}</small>
      </div>
      {open && <p className={css.warning} role="status">{t('openAccess')}</p>}
      <Checkbox label={t('writable')} checked={draft.writable} disabled={disabled} onChange={(writable) => { set({ writable }) }} />
      <Checkbox label={t('ownDispatch')} checked={draft.dispatch} disabled={disabled} onChange={(dispatch) => { set({ dispatch }) }} />
      {!draft.dispatch && <p className={css.hint}>{t(defaultDispatch ? 'noDispatchDefault' : 'noDispatchIgnored')}</p>}
      {draft.dispatch && (
        <div className={css.dispatch}>
          <ChoiceField choose={t('choose')} label={t('agentPreset')} value={draft.agentPreset} options={choices?.presets} disabled={disabled}
            onChange={(agentPreset) => { set({ agentPreset }) }} />
          <ChoiceField choose={t('choose')} label={t('provider')} value={draft.provider} options={choices?.providers} disabled={disabled}
            onChange={(next) => { set({ provider: next, model: next === draft.provider ? draft.model : '' }) }} />
          <ChoiceField choose={t('choose')} label={t('model')} value={draft.model}
            options={choices?.providers === undefined ? undefined : provider?.models ?? []} disabled={disabled}
            onChange={(next) => { set({ model: next }) }} />
          <div className={css.field}>
            <label htmlFor={cwdId}>{t('cwd')}</label>
            <input id={cwdId} className={css.text} value={draft.cwd} placeholder={t('cwdPlaceholder')} disabled={disabled}
              onChange={(event) => { set({ cwd: event.target.value }) }} />
          </div>
          {problem !== undefined && <p className={css.hint} role="status">{t(problem)}</p>}
        </div>
      )}
    </div>
  )
}
