/**
 * The import dialog: the servers found in the Codex and Claude Code configuration files, the picks to import with the
 * acknowledgement of the local commands among them, and what became of each picked server.
 */
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Checkbox, Modal, StateDot, focusWithoutRing, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { OpenImportState } from './import-store.ts'
import type { ConnectorsLocaleKey } from './locales.ts'
import { credentialRef } from '../server-form.ts'
import type { ImportBlock, ImportItem, ImportPick, ImportResult, ImportSource } from '../types.ts'
import shared from './CustomServers.module.css'
import css from './ImportServers.module.css'

type T = Translate<ConnectorsLocaleKey>

/** One titled part of the list: the servers of a source file, or the local-scope servers of the Claude Code file. */
interface Group {
  readonly title: 'import.codex' | 'import.claudeUser' | 'import.claudeLocal'
  /** The source file; the local-scope group leaves it to the user-scope group of the same file. */
  readonly path: string | undefined
  readonly note: ConnectorsLocaleKey | undefined
  /** Why the group lists no server: the file is missing or unreadable, or holds none for this group. */
  readonly state: ConnectorsLocaleKey | undefined
  /** The servers, by project directory in the local scope and in one section without a project otherwise. */
  readonly sections: readonly { readonly project: string | undefined; readonly items: readonly ImportItem[] }[]
}

/** The picks of one scan's list; the list of a later scan starts from its own. */
interface Choice {
  readonly scan: number
  readonly picked: ReadonlySet<string>
  /** Whether the risk of the picked local commands is acknowledged. */
  readonly acknowledged: boolean
}

function fileState(source: ImportSource, empty: boolean): ConnectorsLocaleKey | undefined {
  switch (source.state) {
    case 'missing': return 'import.file.missing'
    case 'unreadable': return `import.file.${source.reason}`
    case 'read': return empty ? 'import.file.empty' : undefined
    /* v8 ignore next -- ImportSource.state is a closed union */
    default: return assertNever(source)
  }
}

function groupsOf(source: ImportSource): readonly Group[] {
  const servers = source.state === 'read' ? source.servers : []
  switch (source.kind) {
    case 'codex':
      return [{
        title: 'import.codex', path: source.path, note: undefined, state: fileState(source, servers.length === 0),
        sections: [{ project: undefined, items: servers }],
      }]
    case 'claude-code': {
      const user = servers.filter(item => item.project === undefined)
      const projects = new Map<string, ImportItem[]>()
      for (const item of servers) {
        if (item.project !== undefined) projects.set(item.project, [...projects.get(item.project) ?? [], item])
      }
      const scoped: Group = {
        title: 'import.claudeUser', path: source.path, note: undefined, state: fileState(source, user.length === 0),
        sections: [{ project: undefined, items: user }],
      }
      if (projects.size === 0) return [scoped]
      return [scoped, {
        title: 'import.claudeLocal', path: undefined, note: 'import.localNote', state: undefined,
        sections: [...projects].map(([project, items]) => ({ project, items })),
      }]
    }
    /* v8 ignore next -- ImportSourceKind is a closed union */
    default: return assertNever(source.kind)
  }
}

/** The key under which the Host treats two server names as one. */
function nameKey(item: ImportItem): string {
  return credentialRef(item.name, '')
}

/**
 * The picks a list starts with: each importable server outside the local scope that its source has switched on, and
 * only the first of the servers with one name.
 */
function defaultPicks(items: readonly ImportItem[]): ReadonlySet<string> {
  const names = new Set<string>()
  const picked = new Set<string>()
  for (const item of items) {
    if (item.blocked !== undefined || item.project !== undefined || item.notes.includes('disabled') || names.has(nameKey(item))) continue
    names.add(nameKey(item))
    picked.add(item.id)
  }
  return picked
}

/**
 * Pick or drop one server. Picking it drops a picked server of the same name, and a picked local command asks for
 * the acknowledgement again.
 */
function toggled(choice: Choice, items: readonly ImportItem[], item: ImportItem, checked: boolean): Choice {
  const picked = new Set(choice.picked)
  if (checked) {
    for (const other of items) if (nameKey(other) === nameKey(item)) picked.delete(other.id)
    picked.add(item.id)
  } else {
    picked.delete(item.id)
  }
  return { ...choice, picked, acknowledged: choice.acknowledged && !(checked && item.transport === 'stdio') }
}

function outcomeOf(result: ImportResult, t: T): { readonly mark: StateDotState; readonly text: string } {
  switch (result.status) {
    case 'imported': return { mark: 'done', text: t('import.outcome.imported') }
    case 'sign-in':
    case 'unconfirmed':
    case 'sign-in-unavailable': return { mark: 'warning', text: t(`import.outcome.${result.status}`) }
    case 'missing-value': return { mark: 'warning', text: t('import.outcome.missing-value', { references: result.references.join(', ') }) }
    case 'failed': return { mark: 'error', text: t('import.outcome.failed', { message: result.message }) }
    case 'skipped': return { mark: 'idle', text: t('import.outcome.skipped') }
    /* v8 ignore next -- ImportOutcome.status is a closed union */
    default: return assertNever(result)
  }
}

function itemsOf(groups: readonly Group[]): readonly ImportItem[] {
  return groups.flatMap(group => group.sections.flatMap(section => section.items))
}

function Blocked({ block, t }: { readonly block: ImportBlock; readonly t: T }): ReactNode {
  if (block.kind !== 'draft') return <p>{t(`import.blocked.${block.kind}`, 'detail' in block ? { detail: block.detail } : undefined)}</p>
  return (
    <>
      <p>{t('import.blocked.draft')}</p>
      <ul className={css.problems}>
        {block.problems.map(problem => <li key={problem}>{t(`problem.${problem}`)}</li>)}
      </ul>
    </>
  )
}

function Item({ item, checked, clash, disabled, t, onToggle }: {
  readonly item: ImportItem
  readonly checked: boolean
  /** Whether another importable server has the same name. */
  readonly clash: boolean
  readonly disabled: boolean
  readonly t: T
  readonly onToggle: (checked: boolean) => void
}): ReactNode {
  return (
    <li className={css.item}>
      <Checkbox className={css.pick} label={item.name} checked={checked} disabled={disabled || item.blocked !== undefined}
        onChange={onToggle} />
      <div className={css.detail}>
        {item.target === '' ? null : <p className={css.target}>{item.target}</p>}
        {item.keys.length === 0
          ? null
          : <p className={css.keys}>{t(item.transport === 'stdio' ? 'import.env' : 'import.headers', { names: item.keys.join(', ') })}</p>}
        {item.blocked === undefined
          ? (
            <>
              {item.notes.map(note => <p key={note}>{t(`import.note.${note}`)}</p>)}
              {item.references.map(({ name, configured, fillable }) => configured
                ? null
                : <p key={name}>{t(fillable ? 'import.reference.fillable' : 'import.reference.environment', { name })}</p>)}
              {clash ? <p>{t('import.sameName')}</p> : null}
            </>
          )
          : <Blocked block={item.blocked} t={t} />}
      </div>
    </li>
  )
}

function Groups({ groups, picked, clashes, disabled, t, onToggle }: {
  readonly groups: readonly Group[]
  readonly picked: ReadonlySet<string>
  /** The name keys that more than one importable server has. */
  readonly clashes: ReadonlySet<string>
  readonly disabled: boolean
  readonly t: T
  readonly onToggle: (item: ImportItem, checked: boolean) => void
}): ReactNode {
  return (
    <div className={css.groups}>
      {groups.map(group => (
        <section key={group.title} className={css.group} aria-label={t(group.title)}>
          <div className={css.groupHead}>
            <h3 className={css.groupTitle}>{t(group.title)}</h3>
            {group.path === undefined ? null : <p className={css.path}>{group.path}</p>}
            {group.note === undefined ? null : <p className={css.groupNote}>{t(group.note)}</p>}
          </div>
          {group.state === undefined
            ? group.sections.map(section => (
              <div key={section.project ?? ''} className={css.project}>
                {section.project === undefined ? null : <h4 className={css.projectPath}>{section.project}</h4>}
                <ul className={css.list}>
                  {section.items.map(item => (
                    <Item key={item.id} item={item} checked={picked.has(item.id)} clash={clashes.has(nameKey(item))} disabled={disabled}
                      t={t} onToggle={(checked) => { onToggle(item, checked) }} />
                  ))}
                </ul>
              </div>
            ))
            : <p className={css.fileState}>{t(group.state)}</p>}
        </section>
      ))}
    </div>
  )
}

function Results({ id, items, results, t }: {
  /** The list's element id, by which the Done button names the list as its description. */
  readonly id: string
  readonly items: readonly ImportItem[]
  readonly results: readonly ImportResult[]
  readonly t: T
}): ReactNode {
  const byId = new Map(results.map(result => [result.id, result]))
  return (
    <ul id={id} className={css.list}>
      {items.map((item) => {
        const result = byId.get(item.id)
        if (result === undefined) return null
        const { mark, text } = outcomeOf(result, t)
        return (
          <li key={item.id} className={css.result}>
            <span className={css.resultMark}><StateDot state={mark} /></span>
            <div className={css.resultText}>
              <span className={css.resultName}>{item.name}</span>
              <span className={css.resultOutcome}>{text}</span>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * Show the import in one modal through its phases: the scan, a failed scan with a retry, the found servers with the
 * picks, and what became of each picked server. A list starts with the picks of {@link defaultPicks}, and servers of
 * one name take one pick. While a local command is picked, the import waits for the risk acknowledgement. While an
 * import runs, no pick changes. When a change of phase removes the focused control, focus returns into the dialog: to
 * the Done button, which the outcomes describe, or else to the dialog itself.
 * @param props - the dialog's state, the translator, and the callbacks that scan again, import the picks, and close.
 * @returns the modal.
 */
export function ImportServersDialog({ state, t, onRetry, onImport, onClose }: {
  readonly state: OpenImportState
  readonly t: T
  readonly onRetry: () => void
  readonly onImport: (picks: readonly ImportPick[]) => void
  readonly onClose: () => void
}): ReactNode {
  const [choice, setChoice] = useState<Choice | undefined>(undefined)
  const footer = useRef<HTMLDivElement>(null)
  const done = useRef<HTMLButtonElement>(null)
  const outcomes = useId()
  const { phase } = state
  useLayoutEffect(() => {
    const dialog = footer.current?.closest<HTMLElement>('[role="dialog"]')
    /* v8 ignore next -- The footer and its dialog are mounted whenever the effect runs. */
    if (dialog == null) return
    if (!dialog.contains(dialog.ownerDocument.activeElement)) focusWithoutRing(done.current ?? dialog, { preventScroll: true })
  }, [phase])
  const frame = (body: ReactNode, buttons: ReactNode, risk: ReactNode = null): ReactNode => (
    <Modal open title={t('import.title')} closeLabel={t('close')} onClose={onClose} className={css.dialog as string}
      contentClassName={css.content as string}
      footer={<div ref={footer} className={css.footer}>{risk}<div className={css.buttons}>{buttons}</div></div>}>
      {body}
    </Modal>
  )
  const close = <Button variant="outline" onClick={onClose}>{t('close')}</Button>
  switch (state.phase) {
    case 'scanning':
      return frame(
        <p className={css.status} role="status"><StateDot state="ongoing" />{t('import.scanning')}</p>,
        <Button variant="outline" onClick={onClose}>{t('form.cancel')}</Button>,
      )
    case 'failed':
      return frame(
        <p className={shared.notice} role="alert">
          {t('import.scanFailed', { message: state.message })}
          <Button variant="ghost" size="sm" className={shared.noticeAction} onClick={onRetry}>{t('retry')}</Button>
        </p>,
        close,
      )
    case 'preview': {
      const groups = state.sources.flatMap(groupsOf)
      const items = itemsOf(groups)
      const importable = items.filter(item => item.blocked === undefined)
      const names = importable.map(nameKey)
      const current = choice?.scan === state.scan ? choice : { scan: state.scan, picked: defaultPicks(items), acknowledged: false }
      const picks = importable.filter(item => current.picked.has(item.id))
      const risky = picks.some(item => item.transport === 'stdio')
      return frame(
        <div className={css.preview}>
          {state.stale ? <p className={shared.notice} role="alert">{t('import.stale')}</p> : null}
          {state.failure === undefined
            ? null
            : <p className={shared.notice} role="alert">{t('import.refused', { message: state.failure })}</p>}
          <Groups groups={groups} picked={current.picked} clashes={new Set(names.filter((name, index) => names.indexOf(name) !== index))}
            disabled={state.importing} t={t} onToggle={(item, checked) => { setChoice(toggled(current, importable, item, checked)) }} />
        </div>,
        importable.length === 0
          ? close
          : (
            <>
              <Button variant="outline" disabled={state.importing} onClick={onClose}>{t('form.cancel')}</Button>
              <Button variant="primary" aria-busy={state.importing}
                disabled={state.importing || picks.length === 0 || (risky && !current.acknowledged)}
                onClick={() => { onImport(picks.map(({ id, digest }) => ({ id, digest }))) }}>
                {state.importing ? <StateDot state="ongoing" /> : null}
                {state.importing ? t('import.importing') : t('import.confirm', { count: String(picks.length) })}
              </Button>
            </>
          ),
        risky
          ? (
            <div className={css.risk}>
              <p>{t('import.risk')}</p>
              <Checkbox className={css.acknowledgement} label={t('import.acknowledge')} checked={current.acknowledged}
                disabled={state.importing} onChange={(acknowledged) => { setChoice({ ...current, acknowledged }) }} />
            </div>
          )
          : null,
      )
    }
    case 'done':
      return frame(
        <Results id={outcomes} items={itemsOf(state.sources.flatMap(groupsOf))} results={state.results} t={t} />,
        <Button ref={done} variant="primary" aria-describedby={outcomes} onClick={onClose}>{t('import.done')}</Button>,
      )
    /* v8 ignore next -- OpenImportState.phase is a closed union */
    default: return assertNever(state)
  }
}
