/** Fields shared by manual creation and editing inside the existing Rules view. */
import type { ChangeEvent, ReactNode } from 'react'
import { useCallback, useId, useRef, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkspaceId, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ScheduleCatalogEntry, SchedulePatch, ScheduleTargetRequest } from '@deepseek-ai/dsh-schedule/client'
import { Cron, RRule } from '@deepseek-ai/dsh-util-time'
import clsx from 'clsx'
import { DEFAULT_WORKSPACE_DIRECTORY, workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import { IconClockOutlineRegular, Input, PathLabel } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ClockPicker } from './ClockPicker.tsx'
import { DatePicker } from './DatePicker.tsx'
import { defaultTiming, rruleFromDraft, timingFromDraft, timingFromRecord } from './editor-timing.ts'
import type { FrequencyPreset, TimingDraft } from './editor-timing.ts'
import { RuleSelectRow, RuleZoneRow } from './RuleSelectRow.tsx'
import { clockLabel, formatScheduleFrequency, zoneLabel } from './schedule-format.ts'
import type { FrequencyZone } from './schedule-format.ts'
import { RuleStepper, RuleWeekdayRow } from './TaskRuleControls.tsx'
import { IconCalendarOutlineRegular } from './CalendarIcon.tsx'
import type { TaskManagerKey } from './task-manager-locales.ts'
import css from './TaskManagerPage.module.css'

/** Local form values; only Save writes a task. */
export interface TaskEditorDraft extends TimingDraft {
  readonly title: string
  readonly prompt: string
  readonly target: 'session' | 'new_once' | 'new'
  readonly sessionId: string
  /** Id of the Workspace a created Session belongs to; empty for a destination that names none. */
  readonly workspaceId: string
}

/** Registered Workspaces offered as the Workspace of a created Session. */
interface ProjectChoices {
  /** One choice per Workspace: its id, its label, and the main directory shown under the label. */
  readonly items: readonly { readonly value: string; readonly label: string; readonly path: string }[]
  /** Workspace a new destination starts with: the default Workspace, else the first listed one, else empty. */
  readonly defaultWorkspaceId: string
  /** Whether the Workspace list has arrived; until then an id that matches no choice is not known to be deleted. */
  readonly ready: boolean
}

/** Label Workspaces as the Workspace list does and select the Workspace a new destination starts with. */
export function projectChoices(
  { items: workspaces, phase }: Pick<WorkspaceSnapshot, 'items' | 'phase'>, defaultName: string,
): ProjectChoices {
  return {
    ready: phase === 'ready',
    items: workspaces.map(workspace => ({
      value: workspace.workspaceId, label: workspaceDisplayTitle(workspace.title, defaultName), path: workspace.path,
    })),
    defaultWorkspaceId: (workspaces.find(workspace => workspace.title === DEFAULT_WORKSPACE_DIRECTORY) ?? workspaces[0])?.workspaceId ?? '',
  }
}

/**
 * Name the Workspace a destination holds.
 * @param projects - Registered Workspaces and whether their list has arrived.
 * @param workspaceId - Stored Workspace id; empty for a destination that names none.
 * @param t - Translator of the task manager.
 * @returns the Workspace's label, Ungrouped for no Workspace, Deleted workspace for an id that the arrived list
 * lacks, or empty text while the list has not arrived.
 */
function projectLabel(projects: ProjectChoices, workspaceId: string, t: PropsLocale<'schedule.manager'>['t']): string {
  const label = projects.items.find(choice => choice.value === workspaceId)?.label
  if (label !== undefined) return label
  if (workspaceId === '') return t('host.ungrouped')
  return projects.ready ? t('host.projectMissing') : ''
}

/** Initialize a new task without creating or activating a Session. */
export function newTaskDraft(): TaskEditorDraft {
  return { ...defaultTiming(), title: '', prompt: '', target: 'new_once', sessionId: '', workspaceId: '' }
}

/** Seed an edit without normalizing unsupported stored rules. */
export function taskDraft(task: ScheduleCatalogEntry): TaskEditorDraft {
  return {
    ...timingFromRecord(task), title: task.title, prompt: task.prompt,
    target: task.target.kind, sessionId: task.target.kind === 'session' ? task.target.sessionId : '',
    workspaceId: task.target.kind === 'session' ? '' : task.target.create.workspaceId ?? '',
  }
}

/**
 * Validate the form while retaining untouched stored timing.
 * @param draft - Current form values.
 * @param changes - Existing task patch; omitted validates a new timing as well.
 * @returns First correction key, `incomplete` for missing required fields, or undefined when valid.
 */
export function taskDraftIssue(draft: TaskEditorDraft, changes?: SchedulePatch): TaskManagerKey | 'incomplete' | undefined {
  if (draft.title.trim() === '' || draft.prompt.trim() === '' || draft.target === 'session' && draft.sessionId === '') return 'incomplete'
  if (draft.title.trim().length > 120) return 'rule.invalidTitle'
  if (draft.frequency !== 'once' && draft.frequency !== 'advanced'
    && (!/^[1-9]\d*$/.test(draft.interval) || !Number.isSafeInteger(Number(draft.interval)))) return 'rule.invalidInterval'
  if (draft.frequency === 'weekly' && draft.weekdays.length === 0) return 'rule.requiredWeekday'
  if (draft.frequency === 'monthly' && (!Number.isInteger(draft.monthDay) || draft.monthDay < 1 || draft.monthDay > 31)) return 'rule.invalidMonthDay'
  if (draft.frequency === 'daily' && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(draft.dailyTime)) return 'rule.invalidTime'
  // An untouched stored rule remains authoritative for a content-only edit.
  if (changes !== undefined && changes.timing === undefined) return undefined
  const timing = timingFromDraft(draft, true)
  const parsed = timing.kind === 'cron' ? Cron.parse(timing.cron.expression, timing.cron.time_zone)
    : timing.kind === 'rrule' ? RRule.parse(timing.rrule, { rejectIneffectiveSetPositions: true }) : undefined
  if (parsed?.kind !== 'rejected') return undefined
  if (parsed.reason === 'time_zone') return 'rule.invalidZone'
  if (parsed.reason === 'density') return 'rule.tooComplex'
  return draft.frequency === 'advanced' ? 'rule.invalid' : 'rule.invalidTime'
}

/** Only meaningful field changes enter the CAS edit; untouched timing is never rewritten. */
export function taskDraftPatch(draft: TaskEditorDraft, original: ScheduleCatalogEntry, intervalFromNow = false): SchedulePatch {
  const seeded = taskDraft(original)
  const timingChanged = JSON.stringify(timingFromDraft(draft)) !== JSON.stringify(timingFromDraft(seeded))
  const targetChanged = draft.target !== seeded.target || draft.sessionId !== seeded.sessionId || draft.workspaceId !== seeded.workspaceId
  return {
    ...(draft.title.trim() === seeded.title.trim() ? {} : { title: draft.title.trim() }),
    ...(draft.prompt.trim() === seeded.prompt.trim() ? {} : { prompt: draft.prompt.trim() }),
    ...(timingChanged ? { timing: timingFromDraft(draft, intervalFromNow) } : {}),
    ...(targetChanged ? { target: draftTarget(draft, original) } : {}),
  }
}

/** Reapply changed field groups only after the user chooses to review a newer revision. */
export function reapplyTaskDraft(draft: TaskEditorDraft, latest: ScheduleCatalogEntry, changes: SchedulePatch): TaskEditorDraft {
  const { title, prompt, target, sessionId, workspaceId, ...timing } = draft
  const { title: latestTitle, prompt: latestPrompt, target: latestTarget,
    sessionId: latestSessionId, workspaceId: latestWorkspaceId, ...latestTiming } = taskDraft(latest)
  return {
    ...(changes.timing === undefined ? latestTiming : timing),
    title: changes.title === undefined ? latestTitle : title,
    prompt: changes.prompt === undefined ? latestPrompt : prompt,
    ...(changes.target === undefined
      ? { target: latestTarget, sessionId: latestSessionId, workspaceId: latestWorkspaceId } : { target, sessionId, workspaceId }),
  }
}

/**
 * Resolve the explicit destination. While the Workspace is unchanged, the stored preset stays, and so does the
 * directory of a stored destination that names no Workspace.
 */
export function draftTarget(draft: TaskEditorDraft, original?: ScheduleCatalogEntry): ScheduleTargetRequest {
  if (draft.target === 'session') return { kind: 'session', sessionId: draft.sessionId as SessionId }
  const previous = original?.target.kind === 'session' ? undefined : original?.target.create
  const unchanged = (previous?.workspaceId ?? '') === draft.workspaceId
  const create = {
    ...(draft.workspaceId === '' ? {} : { workspaceId: draft.workspaceId as WorkspaceId }),
    ...(draft.workspaceId === '' && previous?.cwd !== undefined ? { cwd: previous.cwd } : {}),
    ...(unchanged && previous?.agentPreset !== undefined ? { agentPreset: previous.agentPreset } : {}),
  }
  return { kind: draft.target, create }
}

/**
 * Render manual creation and inline edits with the existing task rule controls.
 * @param props.disabled - whether the fields reject input.
 * @param props.held - whether a disabled state keeps the enabled look because it lasts only one brief request.
 */
export function TaskEditorFields({ draft, onChange, projects, disabled, held, original, t }: {
  readonly draft: TaskEditorDraft
  readonly onChange: (draft: TaskEditorDraft) => void
  readonly projects: ProjectChoices
  readonly disabled: boolean
  readonly held: boolean
  readonly original?: ScheduleCatalogEntry | undefined
  readonly t: PropsLocale<'schedule.manager'>['t']
}): ReactNode {
  const [dateOpen, setDateOpen] = useState(false)
  const [clockOpen, setClockOpen] = useState(false)
  const dateAnchor = useRef<HTMLButtonElement>(null)
  const clockAnchor = useRef<HTMLButtonElement>(null)
  const id = useId()
  const dateAnchorName = `--dsh-schedule-date-${id.replace(/[^\w-]/g, '')}`
  const clockAnchorName = `--dsh-schedule-clock-${id.replace(/[^\w-]/g, '')}`
  const rowId = useCallback((name: string): string => `${id}-${name}`, [id])
  const change = useCallback((patch: Partial<TaskEditorDraft>): void => { onChange({ ...draft, ...patch }) }, [draft, onChange])
  const clock = draft.frequency === 'daily' ? `${draft.dailyTime}:00` : draft.start.slice(11)
  const frequencyZone: FrequencyZone = { system: Intl.DateTimeFormat().resolvedOptions().timeZone, label: zone => zoneLabel(zone, t) }
  const targetLabel = (target: TaskEditorDraft['target']): string =>
    t(target === 'session' ? 'host.currentConversation' : target === 'new_once' ? 'host.targetNewOnce' : 'host.targetNew')
  const currentSessionId = original?.target.kind === 'session' ? original.target.sessionId : ''
  const weekdays = draft.frequency === 'weekly' && draft.weekdays.length === 5 && [1, 2, 3, 4, 5].every(day => draft.weekdays.includes(day))
  const frequencyItems = [
    { id: 'weekly', label: t('rule.weekly') }, { id: 'weekdays', label: t('rule.weekdays') },
    { id: 'daily', label: t('rule.daily') }, { id: 'hourly', label: t('rule.everyHours') },
    { id: 'minutely', label: t('rule.everyMinutes') }, { id: 'monthly', label: t('host.frequency.monthly') },
    { id: 'once', label: t('rule.once') }, { id: 'advanced', label: t('host.frequency.advanced') },
  ]
  const frequencyValue = weekdays ? 'weekdays' : draft.frequency
  // The directory line tells which folder a Workspace title such as Default workspace stands for.
  const workspaceItems = projects.items.map(choice => ({
    id: choice.value, label: <span className={css.workspaceMenuItem}><span>{choice.label}</span>
      <PathLabel path={choice.path} className={css.workspaceMenuPath} /></span>,
  }))
  const changeTitle = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    change({ title: event.target.value })
  }, [change])
  const changeTarget = useCallback((value: string): void => {
    change({ target: value as TaskEditorDraft['target'],
      sessionId: value === 'session' ? currentSessionId : draft.sessionId,
      workspaceId: value === 'session' ? '' : draft.target === 'session' ? projects.defaultWorkspaceId : draft.workspaceId })
  }, [change, currentSessionId, draft, projects.defaultWorkspaceId])
  const changeWorkspace = useCallback((workspaceId: string): void => { change({ workspaceId }) }, [change])
  const changeFrequency = useCallback((value: string): void => {
    const frequency = value === 'weekdays' ? 'weekly' : value as FrequencyPreset
    change({ frequency, ...(value === 'weekdays' ? { weekdays: [1, 2, 3, 4, 5] } : {}),
      ...(frequency === 'advanced' ? { rrule: rruleFromDraft(draft, original === undefined) } : {}) })
  }, [change, draft, original])
  const changeInterval = useCallback((value: number): void => { change({ interval: String(value) }) }, [change])
  const toggleWeekday = useCallback((day: number): void => {
    change({ weekdays: draft.weekdays.includes(day)
      ? draft.weekdays.filter(value => value !== day) : [...draft.weekdays, day].sort() })
  }, [change, draft.weekdays])
  const changeMonthDay = useCallback((value: number): void => { change({ monthDay: value }) }, [change])
  const pickDate = useCallback((date: string): void => {
    change({ start: `${date}T${clock}` })
    setDateOpen(false)
  }, [change, clock])
  const closeDatePicker = useCallback((): void => { setDateOpen(false) }, [])
  const pickTime = useCallback((time: string): void => {
    change(draft.frequency === 'daily' ? { dailyTime: time.slice(0, 5) }
      : { start: `${draft.start.slice(0, 10)}T${time}` })
  }, [change, draft.frequency, draft.start])
  const closeClockPicker = useCallback((): void => { setClockOpen(false) }, [])
  const changeZone = useCallback((timeZone: string): void => { change({ timeZone }) }, [change])
  return <fieldset disabled={disabled} className={held ? `${css.taskEditor} ${css.editorHeld}` : css.taskEditor} onKeyDownCapture={(event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !dateOpen && !clockOpen) return
    event.preventDefault(); event.stopPropagation()
    if (dateOpen) { setDateOpen(false); dateAnchor.current?.focus() }
    else { setClockOpen(false); clockAnchor.current?.focus() }
  }}>
    <label className={css.editorField}>{t('detail.name')}<Input value={draft.title} maxLength={120} aria-required placeholder={t('detail.namePlaceholder')}
      onChange={changeTitle} /></label>
    <label className={css.editorField}>{t('detail.instruction')}<textarea className={css.instruction} aria-required placeholder={t('detail.instructionPlaceholder')}
      value={draft.prompt} onChange={(event) => { change({ prompt: event.target.value }) }} /></label>
    <section className={css.editorField} aria-label={t('host.location')}><h3>{t('host.location')}</h3><div className={css.ruleRows}>
      <RuleSelectRow label={t('host.target')} value={draft.target} current={targetLabel(draft.target)} disabled={disabled}
        listClassName={css.targetMenu} items={[
          ...(currentSessionId === '' ? [] : [{ id: 'session', label: targetLabel('session') }]),
          ...(['new_once', 'new'] as const).map(value => ({
            id: value, label: <span className={css.targetMenuItem}><span>{targetLabel(value)}</span>
              <span className={css.targetMenuDescription}>{t(value === 'new_once' ? 'host.targetNewOnceHelp' : 'host.targetNewHelp')}</span></span>,
          })),
        ]}
        onChange={changeTarget} />
      {draft.target !== 'session' && <RuleSelectRow label={t('host.project')} value={draft.workspaceId} disabled={disabled}
        current={projectLabel(projects, draft.workspaceId, t)}
        listClassName={css.workspaceMenu} items={workspaceItems.length === 0 ? [{ id: '', label: t('host.ungrouped'), disabled: true }]
          : workspaceItems} onChange={changeWorkspace} />}
    </div></section>
    <section className={css.editorField} aria-label={t('rule.title')}><h3>{t('rule.title')}</h3><div className={css.ruleRows}>
      <RuleSelectRow label={t('rule.repeat')} value={frequencyValue} disabled={disabled} items={frequencyItems}
        current={(frequencyItems.find(item => item.id === frequencyValue) as { label: string }).label} onChange={changeFrequency} />
      {draft.frequency !== 'once' && draft.frequency !== 'advanced' && <div className={css.ruleRow}>
        <label className={css.ruleLabel} htmlFor={rowId('interval')}>{t('host.interval')}</label>
        <RuleStepper id={rowId('interval')} min={1} max={Number.MAX_SAFE_INTEGER} value={Number(draft.interval)} disabled={disabled}
          increaseLabel={t('timing.intervalIncrease')} decreaseLabel={t('timing.intervalDecrease')}
          onChange={changeInterval} />
      </div>}
      {draft.frequency === 'weekly' && <RuleWeekdayRow weekdays={draft.weekdays} disabled={disabled} t={t} rowId={rowId}
        onToggle={toggleWeekday} />}
      {draft.frequency === 'monthly' && <div className={css.ruleRow}>
        <label className={css.ruleLabel} htmlFor={rowId('monthDay')}>{t('host.monthDay')}</label>
        <RuleStepper id={rowId('monthDay')} min={1} max={31} value={draft.monthDay} disabled={disabled}
          increaseLabel={t('timing.intervalIncrease')} decreaseLabel={t('timing.intervalDecrease')}
          onChange={changeMonthDay} />
      </div>}
      {draft.frequency === 'once' && <div className={css.ruleRow}>
        <label className={css.ruleLabel} htmlFor={rowId('date')}>{t('timing.date')}</label>
        <button ref={dateAnchor} style={{ anchorName: dateAnchorName }} id={rowId('date')} type="button" disabled={disabled}
          className={clsx(css.ruleInput, css.ruleControl, css.pickerTrigger)} aria-label={t('timing.date')}
          aria-haspopup="dialog" aria-expanded={dateOpen} onClick={() => { setDateOpen(true) }}>
          <span>{draft.start.slice(0, 10).replaceAll('-', '/')}</span><IconCalendarOutlineRegular className={css.pickerIcon} />
        </button>
        <DatePicker open={dateOpen && !disabled} anchorRef={dateAnchor} anchorName={dateAnchorName} value={draft.start.slice(0, 10)}
          onPick={pickDate}
          onClose={closeDatePicker} t={t} />
      </div>}
      {draft.frequency !== 'advanced' && draft.frequency !== 'minutely' && draft.frequency !== 'hourly' && <div className={css.ruleRow}>
        <label className={css.ruleLabel} htmlFor={rowId('time')}>{t('timing.time')}</label>
        <button ref={clockAnchor} style={{ anchorName: clockAnchorName }} id={rowId('time')} type="button" disabled={disabled}
          className={clsx(css.ruleInput, css.ruleControl, css.pickerTrigger)} aria-label={t('timing.time')}
          aria-haspopup="dialog" aria-expanded={clockOpen} onClick={() => { setClockOpen(true) }}>
          <span>{clockLabel(clock)}</span><IconClockOutlineRegular className={css.pickerIcon} />
        </button>
        <ClockPicker open={clockOpen && !disabled} anchorRef={clockAnchor} anchorName={clockAnchorName} value={clock} seconds={draft.frequency !== 'daily'}
          onPick={pickTime} onClose={closeClockPicker} t={t} />
      </div>}
      {(draft.frequency !== 'advanced' || draft.rrule.trim() !== '' && !draft.rrule.trimStart().startsWith('DTSTART')) && <RuleZoneRow value={draft.timeZone} disabled={disabled} t={t}
        onChange={changeZone} />}
    </div></section>
    {draft.frequency === 'advanced' && <div className={css.editorField}>
      {original !== undefined && original.kind !== 'rrule' && original.kind !== 'cron' && draft.rrule === ''
        && <p>{formatScheduleFrequency(original, t, frequencyZone)}</p>}
      <label className={css.editorField}>{t('host.customRule')}<textarea className={css.instruction}
        value={draft.rrule} onChange={(event) => { change({ rrule: event.target.value }) }} /></label>
    </div>}

  </fieldset>
}
