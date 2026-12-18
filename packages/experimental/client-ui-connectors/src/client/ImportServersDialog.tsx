/**
 * The import dialog: the servers found in other tools' configuration files, one tool's list at a time,
 * with the picks to import, the confirmation of the local commands among the picks, and the outcome of each picked
 * server when one of them was not imported.
 */
import {
  useCallback, useId, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type ReactNode,
} from 'react'
import {
  Button, Checkbox, Modal, RiskConfirmation, StateDot, Tag, Tooltip, focusWithoutRing, type StateDotState,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { ImportPreview, OpenImportState } from './import-store.ts'
import type { ConnectorsLocaleKey } from './locales.ts'
import { credentialRef } from '../server-form.ts'
import type { ImportBlock, ImportItem, ImportPick, ImportResult, ImportSource, ImportSourceKind } from '../types.ts'
import shared from './CustomServers.module.css'
import css from './ImportServers.module.css'

type T = Translate<ConnectorsLocaleKey>

/** Seeds the ids of the source buttons and of the list each shows. */
const SOURCES = 'connectors-import-source'

/** The picks of one scan's lists; the lists of a later scan start from their own. */
interface Choice {
  readonly scan: number
  readonly picked: ReadonlySet<string>
  /** While the import asks about the picked local commands, whether their risk is acknowledged. */
  readonly risk: boolean | undefined
}

/** One tag beside a server's name; a press, hover, or focus shows its `hint`. */
interface RowTag {
  readonly key: string
  readonly text: string
  readonly hint: string
}

/** What one scan's lists offer and import under the picks in force. */
interface PreviewView {
  /** The servers that can be imported, in the lists' order. */
  readonly importable: readonly ImportItem[]
  /** The name keys that more than one importable server has. */
  readonly clashes: ReadonlySet<string>
  /** The picks in force: those kept for this scan, or the picks the lists start with. */
  readonly current: Choice
  /** The picked servers, in the lists' order. */
  readonly picks: readonly ImportItem[]
  /** The command lines of the picked local commands. */
  readonly commands: readonly string[]
}

/** The last segment of a directory path with either separator, or the path itself when it has none. */
function folderOf(path: string): string {
  return path.split(/[\\/]/).filter(part => part !== '').at(-1) ?? path
}

/** The servers of one file in the file's order: those outside the projects, then those of each Claude Code project. */
function groupsOf(servers: readonly ImportItem[]): readonly (readonly [project: string | undefined, items: readonly ImportItem[]])[] {
  const groups = new Map<string | undefined, ImportItem[]>()
  for (const item of servers) groups.set(item.project, [...groups.get(item.project) ?? [], item])
  return [...groups]
}

/** The key under which the Host treats two server names as one. */
function nameKey(item: ImportItem): string {
  return credentialRef(item.name, '')
}

/**
 * The picks the lists start with: each importable server outside the Claude Code projects that its source has switched
 * on, and only the first of the servers with one name.
 */
function defaultPicks(items: readonly ImportItem[]): ReadonlySet<string> {
  const names = new Set<string>()
  const picked = new Set<string>()
  for (const item of items) {
    if (item.blocked !== undefined || item.project !== undefined || item.disabled || names.has(nameKey(item))) continue
    names.add(nameKey(item))
    picked.add(item.id)
  }
  return picked
}

/** Pick or drop one server. Picking it drops a picked server of the same name. */
function toggled(choice: Choice, items: readonly ImportItem[], item: ImportItem, checked: boolean): Choice {
  const picked = new Set(choice.picked)
  if (checked) {
    for (const other of items) if (nameKey(other) === nameKey(item)) picked.delete(other.id)
    picked.add(item.id)
  } else {
    picked.delete(item.id)
  }
  return { ...choice, picked }
}

function serversOf(sources: readonly ImportSource[]): readonly ImportItem[] {
  return sources.flatMap(source => source.state === 'read' ? source.servers : [])
}

function viewOf(state: ImportPreview, choice: Choice | undefined): PreviewView {
  const items = serversOf(state.sources)
  const importable = items.filter(item => item.blocked === undefined)
  const names = importable.map(nameKey)
  const clashes = new Set(names.filter((name, index) => names.indexOf(name) !== index))
  const current = choice?.scan === state.scan ? choice : { scan: state.scan, picked: defaultPicks(items), risk: undefined }
  const picks = importable.filter(item => current.picked.has(item.id))
  return { importable, clashes, current, picks, commands: picks.flatMap(item => item.command ?? []) }
}

/** The import request for some previewed servers. */
function picksOf(items: readonly ImportItem[]): ImportPick[] {
  return items.map(({ id, digest }) => ({ id, digest }))
}

function reasonOf(block: ImportBlock, t: T): string {
  if (block.kind !== 'draft') return t(`import.blocked.${block.kind}`, 'detail' in block ? { detail: block.detail } : undefined)
  return [t('import.blocked.draft'), ...block.problems.map(problem => t(`problem.${problem}`))].join('\n')
}

/** Why a server takes no pick, or why its pick does not start as the others do. */
function tagsOf(item: ImportItem, clash: boolean, t: T): readonly RowTag[] {
  if (item.blocked !== undefined) {
    const text = t(item.blocked.kind === 'name-taken' ? 'import.tag.nameTaken' : 'import.tag.blocked')
    return [{ key: 'blocked', text, hint: reasonOf(item.blocked, t) }]
  }
  return [
    ...item.disabled ? [{ key: 'disabled', text: t('import.tag.disabled'), hint: t('import.disabled') }] : [],
    ...clash ? [{ key: 'same-name', text: t('import.tag.sameName'), hint: t('import.sameName') }] : [],
  ]
}

function outcomeOf(result: ImportResult, t: T): { readonly mark: StateDotState; readonly text: string } {
  switch (result.status) {
    case 'imported': return { mark: 'done', text: t('import.outcome.imported') }
    case 'failed': return { mark: 'error', text: t('import.outcome.failed', { message: result.message }) }
    case 'skipped': return { mark: 'idle', text: t('import.outcome.skipped') }
    /* v8 ignore next -- ImportOutcome.status is a closed union */
    default: return assertNever(result)
  }
}

function Row({ item, checked, clash, importing, t, onToggle }: {
  readonly item: ImportItem
  readonly checked: boolean
  /** Whether another importable server has the same name. */
  readonly clash: boolean
  readonly importing: boolean
  readonly t: T
  readonly onToggle: (item: ImportItem, checked: boolean) => void
}): ReactNode {
  const tags = tagsOf(item, clash, t)
  const toggle = useCallback((next: boolean): void => { onToggle(item, next) }, [item, onToggle])
  return (
    <li className={css.item}>
      <Checkbox className={css.pick} label={item.name} checked={checked} disabled={importing || item.blocked !== undefined}
        onChange={toggle} />
      {tags.length === 0
        ? null
        : (
          <span className={css.tags}>
            {tags.map(({ key, text, hint }) => (
              <Tooltip key={key} label={hint} side="top" maxWidth={280} portal openOnClick>
                <button type="button" className={css.hint}>
                  <Tag tone="neutral" className={css.tag}><span className={css.tagText}>{text}</span></Tag>
                </button>
              </Tooltip>
            ))}
          </span>
        )}
    </li>
  )
}

function SourceList({ source, picked, clashes, importing, t, onToggle }: {
  readonly source: ImportSource
  readonly picked: ReadonlySet<string>
  /** The name keys that more than one importable server has. */
  readonly clashes: ReadonlySet<string>
  readonly importing: boolean
  readonly t: T
  readonly onToggle: (item: ImportItem, checked: boolean) => void
}): ReactNode {
  if (source.state !== 'read') {
    return <p className={css.empty}>{t(source.state === 'missing' ? 'import.file.missing' : `import.file.${source.reason}`, { path: source.path })}</p>
  }
  if (source.servers.length === 0) return <p className={css.empty}>{t(source.held > 0 ? 'import.file.held' : 'import.file.empty')}</p>
  return groupsOf(source.servers).map(([project, items]) => {
    const rows = items.map(item => (
      <Row key={item.id} item={item} checked={picked.has(item.id)} clash={clashes.has(nameKey(item))} importing={importing} t={t}
        onToggle={onToggle} />
    ))
    if (project === undefined) return <ul key="user" className={css.list}>{rows}</ul>
    const title = t('import.project', { project: folderOf(project) })
    return (
      <section key={`project:${project}`} className={css.group} aria-label={title}>
        <h3 className={css.groupTitle}>{title}</h3>
        <ul className={css.list}>{rows}</ul>
      </section>
    )
  })
}

/** The button that shows one file's list; it is pressed while that list shows. */
function SourceButton({ kind, pressed, disabled, t, onShow }: {
  readonly kind: ImportSourceKind
  readonly pressed: boolean
  readonly disabled: boolean
  readonly t: T
  readonly onShow: (kind: ImportSourceKind) => void
}): ReactNode {
  const show = useCallback((): void => { onShow(kind) }, [kind, onShow])
  return (
    <button type="button" id={`${SOURCES}-${kind}`} className={css.source} aria-pressed={pressed}
      aria-controls={`${SOURCES}-${kind}-panel`} disabled={disabled} onClick={show}>
      {t(`import.source.${kind}`)}
    </button>
  )
}

/** Where the thumb of the source switch lies in its track. */
interface ThumbPlace {
  readonly left: number
  readonly width: number
  /** Whether the thumb slides there: it does after a press, and not when it is first placed or a width changes. */
  readonly slides: boolean
}

/** The button of a track that shows keyboard focus. A pointer focuses the button it presses without showing it. */
function keyed(root: HTMLElement): HTMLElement | undefined {
  const focused = root.querySelector<HTMLElement>(':focus')
  return focused?.matches(':focus-visible') === true ? focused : undefined
}

/** Scrolls a track so that one of its buttons lies at its middle, as far as the track's ends allow. */
function center(root: HTMLElement, button: HTMLElement, behavior: ScrollBehavior): void {
  root.scrollTo({ left: button.offsetLeft + (button.offsetWidth - root.clientWidth) / 2, behavior })
}

/**
 * The switch that chooses the file whose list shows: one button per file on a track, and a thumb that slides under
 * the pressed button. A track too narrow for its buttons keeps them on one line and scrolls sideways: it fades at an
 * edge past which a button lies, and a press or a change of width brings the pressed button to its middle. A button
 * that shows keyboard focus is brought there instead, when it takes the focus and when a width changes; scrolling at
 * a pointer's focus could move the button from under the pointer before its click.
 */
function SourceSwitch({ kinds, shown, disabled, t, onShow }: {
  readonly kinds: readonly ImportSourceKind[]
  /** The file whose list shows. */
  readonly shown: ImportSourceKind
  readonly disabled: boolean
  readonly t: T
  readonly onShow: (kind: ImportSourceKind) => void
}): ReactNode {
  const track = useRef<HTMLDivElement>(null)
  const [thumb, setThumb] = useState<ThumbPlace | undefined>(undefined)
  const [cut, setCut] = useState({ start: false, end: false })
  const fade = useCallback((): void => {
    const root = track.current
    const buttons = root?.querySelectorAll('button')
    const [first, last] = [buttons?.[0], buttons?.[buttons.length - 1]]
    /* v8 ignore next -- The track is mounted whenever it scrolls or is measured, and holds a button for each file. */
    if (root === null || first === undefined || last === undefined) return
    const start = root.scrollLeft > first.offsetLeft
    // A button's measured edge is a whole number of pixels, up to one pixel past the edge the track lays out.
    const end = root.scrollLeft + root.clientWidth < last.offsetLeft + last.offsetWidth - 1
    setCut(now => now.start === start && now.end === end ? now : { start, end })
  }, [])
  const place = useCallback((press: boolean): void => {
    const root = track.current
    const pressed = root?.querySelector<HTMLElement>('[aria-pressed="true"]')
    /* v8 ignore next -- The track is mounted whenever it is measured, and the button of the shown file is pressed. */
    if (root == null || pressed == null) return
    const { offsetLeft: left, offsetWidth: width } = pressed
    setThumb(placed => ({ left, width, slides: press && placed !== undefined }))
    center(root, keyed(root) ?? pressed, 'auto')
    fade()
  }, [fade])
  const follow = useCallback((event: FocusEvent<HTMLDivElement>): void => {
    const button = keyed(event.currentTarget)
    // At once: Chromium can stop a smooth scroll short of its end when the next one follows it closely, as while Tab is held.
    if (button !== undefined) center(event.currentTarget, button, 'instant')
  }, [])
  useLayoutEffect(() => { place(true) }, [place, shown])
  useLayoutEffect(() => {
    const root = track.current
    /* v8 ignore next -- The track is mounted whenever the effect runs. */
    if (root === null) return
    const observer = new ResizeObserver(() => { place(false) })
    observer.observe(root)
    for (const button of root.querySelectorAll('button')) observer.observe(button)
    return () => { observer.disconnect() }
  }, [place])
  const classes = [css.track, cut.start ? css.cutStart : '', cut.end ? css.cutEnd : ''].join(' ')
  const placed = thumb === undefined
    ? undefined
    : { '--dsh-thumb-left': `${String(thumb.left)}px`, '--dsh-thumb-width': `${String(thumb.width)}px` } as CSSProperties
  return (
    <div className={css.sources} role="group" aria-label={t('import.sources')}>
      <div ref={track} className={classes} onScroll={fade} onFocus={follow}>
        <span aria-hidden="true" className={thumb?.slides === true ? `${css.thumb} ${css.slides}` : css.thumb} style={placed} />
        {kinds.map(kind => (
          <SourceButton key={kind} kind={kind} pressed={kind === shown} disabled={disabled} t={t} onShow={onShow} />
        ))}
      </div>
    </div>
  )
}

/**
 * The preview's content: the notices, the source switch with the lists, and the confirmation of the picked local
 * commands.
 */
function PreviewLists({ state, view, shown, t, setChoice, onShow, onImport }: {
  readonly state: ImportPreview
  readonly view: PreviewView
  /** The file whose list shows. */
  readonly shown: ImportSourceKind
  readonly t: T
  readonly setChoice: (choice: Choice) => void
  readonly onShow: (kind: ImportSourceKind) => void
  readonly onImport: (picks: readonly ImportPick[]) => void
}): ReactNode {
  const { importable, clashes, current, picks, commands } = view
  const togglePick = useCallback((item: ImportItem, checked: boolean): void => {
    setChoice(toggled(current, importable, item, checked))
  }, [current, importable, setChoice])
  const setRisk = useCallback((risk: boolean): void => { setChoice({ ...current, risk }) }, [current, setChoice])
  const cancelRisk = useCallback((): void => { setChoice({ ...current, risk: undefined }) }, [current, setChoice])
  const confirmRisk = useCallback((): void => {
    setChoice({ ...current, risk: undefined })
    onImport(picksOf(picks))
  }, [current, onImport, picks, setChoice])
  return (
    <div className={css.preview}>
      {state.stale ? <p className={shared.notice} role="alert">{t('import.stale')}</p> : null}
      {state.failure === undefined
        ? null
        : <p className={shared.notice} role="alert">{t('import.refused', { message: state.failure })}</p>}
      <SourceSwitch kinds={state.sources.map(({ kind }) => kind)} shown={shown} disabled={state.importing} t={t} onShow={onShow} />
      <div className={css.panels}>
        {state.sources.map((source) => {
          const hidden = source.kind !== shown
          return (
            <div key={source.kind} id={`${SOURCES}-${source.kind}-panel`} role="group" aria-labelledby={`${SOURCES}-${source.kind}`}
              className={css.panel} aria-hidden={hidden ? true : undefined} inert={hidden}>
              <SourceList source={source} picked={current.picked} clashes={clashes} importing={state.importing} t={t}
                onToggle={togglePick} />
            </div>
          )
        })}
      </div>
      <RiskConfirmation open={current.risk !== undefined} title={t(commands.length === 1 ? 'stdio.title' : 'import.riskTitle')}
        description={t('import.risk', { commands: commands.join(t('import.riskSeparator')) })}
        acknowledgeLabel={t(commands.length === 1 ? 'stdio.acknowledge' : 'import.acknowledge')} cancelLabel={t('form.cancel')}
        closeLabel={t('close')} confirmLabel={t('import.confirm')}
        acknowledged={current.risk === true} onAcknowledgedChange={setRisk} onCancel={cancelRisk} onConfirm={confirmRisk} />
    </div>
  )
}

/**
 * The preview's footer: the number of picks in every list, then Cancel and Import. The number describes Import, which
 * asks about the picked local commands before it imports.
 */
function PreviewButtons({ importing, view, t, setChoice, onImport, onClose }: {
  readonly importing: boolean
  readonly view: PreviewView
  readonly t: T
  readonly setChoice: (choice: Choice) => void
  readonly onImport: (picks: readonly ImportPick[]) => void
  readonly onClose: () => void
}): ReactNode {
  const { current, picks, commands } = view
  const picked = useId()
  const start = useCallback((): void => {
    if (commands.length === 0) onImport(picksOf(picks))
    else setChoice({ ...current, risk: false })
  }, [commands, current, onImport, picks, setChoice])
  return (
    <>
      <span id={picked} className={css.picked}>{t('import.picked', { count: String(picks.length) })}</span>
      <span className={css.actions}>
        <Button variant="outline" disabled={importing} onClick={onClose}>{t('form.cancel')}</Button>
        <Button variant="primary" aria-busy={importing} aria-describedby={picked} disabled={importing || picks.length === 0}
          onClick={start}>
          {importing ? <StateDot state="ongoing" /> : null}
          {importing ? t('import.importing') : t('import.confirm')}
        </Button>
      </span>
    </>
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
 * picks, and the outcomes of an import that did not write every pick. The servers are listed by name, one file of the
 * scan at a time. A switch with one button for each file chooses the list that shows; its thumb slides to the pressed
 * button, and its buttons keep one line, which scrolls sideways where the dialog is too narrow for them. The dialog
 * opens on the first file whose list holds a server, or else on the first file.
 * Every list stays mounted, those that do not show hidden and inert, so the dialog keeps one height. A scan that
 * names no file shows that there is no server, and a file whose servers the tab all holds already shows that they are
 * imported. The lists start with the picks of {@link defaultPicks}, and servers of one name take one pick, in
 * whichever list they are. A tag beside a name says that the server cannot be imported, that an existing server has
 * its name, that its source has it switched off, or that another listed server has its name, and explains on hover,
 * on focus, and at a press. The footer shows the number of picks in every list, which describes the Import button.
 * Import writes the picks of every list; while a local command is among them, it first asks in a second dialog, which
 * names the commands, for the risk acknowledgement. While an import runs, no pick and no
 * list changes. When a change of phase or the closing second dialog leaves focus outside the dialog or on the dialog
 * itself, focus moves to the Done button, which the outcomes describe, or else to the dialog.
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
  const [chosen, setChosen] = useState<ImportSourceKind | undefined>(undefined)
  const buttonRow = useRef<HTMLDivElement>(null)
  const done = useRef<HTMLButtonElement>(null)
  const outcomes = useId()
  const { phase } = state
  const asking = state.phase === 'preview' && choice?.scan === state.scan && choice.risk !== undefined
  useLayoutEffect(() => {
    const dialog = buttonRow.current?.closest<HTMLElement>('[role="dialog"]')
    /* v8 ignore next -- The buttons and their dialog are mounted whenever the effect runs. */
    if (dialog == null) return
    const focused = dialog.ownerDocument.activeElement
    if (!asking && (focused === dialog || !dialog.contains(focused))) focusWithoutRing(done.current ?? dialog, { preventScroll: true })
  }, [phase, asking])
  const frame = (body: ReactNode, buttons: ReactNode, description = ''): ReactNode => (
    <Modal open title={t('import.action')} closeLabel={t('close')} description={description} onClose={onClose}
      className={css.dialog as string} contentClassName={css.content as string}
      footer={<div ref={buttonRow} className={css.buttons}>{buttons}</div>}>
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
      const view = viewOf(state, choice)
      const holder = state.sources.find(source => source.state === 'read' && source.servers.length > 0)
      const shown = chosen ?? (holder ?? state.sources[0])?.kind
      if (shown === undefined) return frame(<p className={css.empty}>{t('import.file.empty')}</p>, close)
      const offered = view.importable.length > 0
      return frame(
        <PreviewLists state={state} view={view} shown={shown} t={t} setChoice={setChoice} onShow={setChosen} onImport={onImport} />,
        offered
          ? <PreviewButtons importing={state.importing} view={view} t={t} setChoice={setChoice} onImport={onImport} onClose={onClose} />
          : close,
        offered ? t('import.intro') : '',
      )
    }
    case 'done':
      return frame(
        <Results id={outcomes} items={serversOf(state.sources)} results={state.results} t={t} />,
        <Button ref={done} variant="primary" aria-describedby={outcomes} onClick={onClose}>{t('import.done')}</Button>,
      )
    /* v8 ignore next -- OpenImportState.phase is a closed union */
    default: return assertNever(state)
  }
}
