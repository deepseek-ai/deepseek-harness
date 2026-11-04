/** The agent that answers a bot: its own dispatcher's preset, model and working directory, or the IM host's default. */
import { useEffect, useId, useState } from 'react'
import { Button, IconFolderOpenOutlineRegular, Menu, SegmentedControl, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ImBotDispatchView } from '../types.ts'
import type { Translate } from './copy.ts'
import { ChoiceField, TextField, type ChoiceGroup } from './DialogParts.tsx'
import type { DispatchChoices } from './model.ts'
import css from './Dialog.module.css'

/** The dispatcher as a dialog holds it. */
export interface DispatchDraft {
  /** Whether the bot has its own dispatcher session; false only while the IM host has a default dispatcher. */
  readonly own: boolean
  readonly agentPreset: string
  readonly provider: string
  readonly model: string
  readonly cwd: string
}

/** Why a dispatcher draft cannot be saved. */
export type DispatchProblem = 'dispatchIncomplete' | 'cwdRelative'

/** One Workspace the working directory can be taken from. */
export interface WorkspaceChoice {
  readonly path: string
  readonly title: string
}

/**
 * Draft of a stored dispatcher.
 * @param dispatch - the bot's dispatcher, if it has one.
 * @param own - whether a draft without a stored dispatcher starts with its own agent; pass true when the IM host has no
 *   default dispatcher, since such a bot is answered only by its own.
 * @returns the dialog fields.
 */
export function dispatchDraft(dispatch: ImBotDispatchView | undefined, own: boolean): DispatchDraft {
  return {
    own: dispatch !== undefined || own, agentPreset: dispatch?.agentPreset ?? '', provider: dispatch?.provider ?? '',
    model: dispatch?.model ?? '', cwd: dispatch?.cwd ?? '',
  }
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
 * @param draft - the dialog fields.
 * @returns the first problem, or undefined when the draft can be saved.
 */
export function dispatchProblem(draft: DispatchDraft): DispatchProblem | undefined {
  if (!draft.own) return undefined
  if ([draft.agentPreset, draft.provider, draft.model, draft.cwd].some(value => value.trim() === '')) return 'dispatchIncomplete'
  return isAbsolutePath(draft.cwd.trim()) ? undefined : 'cwdRelative'
}

/**
 * Dispatcher of a valid draft as the Remote takes it.
 * @param draft - a draft without a problem.
 * @returns the trimmed dispatcher, or undefined without one.
 */
export function dispatchOf(draft: DispatchDraft): ImBotDispatchView | undefined {
  if (!draft.own) return undefined
  return { agentPreset: draft.agentPreset.trim(), provider: draft.provider.trim(), model: draft.model.trim(), cwd: draft.cwd.trim() }
}

/**
 * The groups a choice menu offers: those with options, or undefined when none has one, so the field becomes typed
 * text instead of an empty menu.
 */
function offered(groups: readonly ChoiceGroup[] | undefined): ChoiceGroup[] | undefined {
  const shown = groups?.filter(group => group.options.length > 0) ?? []
  return shown.length === 0 ? undefined : shown
}

/** Separates provider and model in one model choice's id. */
const MODEL_KEY_SEPARATOR = '\u001f'

/**
 * Edit the agent that answers a bot: its preset, model and working directory. Only while the IM host has a default
 * dispatcher does the user also choose between that default and the bot's own agent. The preset and model lists come
 * from the Host; a list it cannot report becomes typed text. The working directory can be taken from a known Workspace.
 * @param props - the draft, its change callback, the choice reader and the known Workspaces.
 * @returns the agent fields.
 */
export function DispatchFields({ t, draft, onChange, defaultDispatch, loadChoices, workspaces, showProblem }: {
  readonly t: Translate
  readonly draft: DispatchDraft
  readonly onChange: (draft: DispatchDraft) => void
  /** Whether the IM host has a default dispatcher for bots without their own. */
  readonly defaultDispatch: boolean
  readonly loadChoices: () => Promise<DispatchChoices>
  readonly workspaces: readonly WorkspaceChoice[]
  /** Whether to state an incomplete draft's problem; the dialog sets it once the user tried to continue. */
  readonly showProblem: boolean
}) {
  const modeId = useId()
  const [choices, setChoices] = useState<DispatchChoices | undefined>()
  const [workspaceMenu, setWorkspaceMenu] = useState(false)
  useEffect(() => {
    if (!draft.own || choices !== undefined) return
    let current = true
    void loadChoices().then((value) => { if (current) setChoices(value) })
    return () => { current = false }
  }, [loadChoices, draft.own, choices])
  const set = (patch: Partial<DispatchDraft>): void => { onChange({ ...draft, ...patch }) }
  const problem = dispatchProblem(draft)
  const presetGroups = offered(choices?.presets === undefined ? undefined
    : [{ id: 'presets', label: '', options: choices.presets.map(preset => ({ id: preset.id, label: preset.name })) }])
  const modelGroups = offered(choices?.providers?.map(provider => ({
    id: provider.id, label: provider.name,
    options: provider.models.map(model => ({ id: `${provider.id}${MODEL_KEY_SEPARATOR}${model.id}`, label: model.name })),
  })))
  return (
    <section className={css.section} aria-label={t('agent')}>
      <h3 className={css.sectionTitle}>{t('agent')}</h3>
      {defaultDispatch
        ? (
          <SegmentedControl id={modeId} label={t('agent')} value={draft.own ? 'own' : 'default'}
            onChange={(mode) => { set({ own: mode === 'own' }) }}
            options={[{ value: 'default', label: t('dispatchDefault') }, { value: 'own', label: t('dispatchOwn') }]} />
        )
        : null}
      {draft.own
        ? (
          <div className={css.group}>
            {presetGroups === undefined
              ? <TextField label={t('agentPreset')} value={draft.agentPreset} onChange={(agentPreset) => { set({ agentPreset }) }} />
              : <ChoiceField label={t('agentPreset')} value={draft.agentPreset} groups={presetGroups} placeholder={t('choose')}
                onChange={(agentPreset) => { set({ agentPreset }) }} />}
            {modelGroups === undefined
              ? (
                <>
                  <TextField label={t('provider')} value={draft.provider} onChange={(provider) => { set({ provider }) }} />
                  <TextField label={t('model')} value={draft.model} onChange={(model) => { set({ model }) }} />
                </>
              )
              : (
                <ChoiceField label={t('model')} groups={modelGroups} placeholder={t('choose')}
                  value={draft.provider === '' && draft.model === '' ? '' : `${draft.provider}${MODEL_KEY_SEPARATOR}${draft.model}`}
                  onChange={(key) => {
                    const [provider = '', model = ''] = key.split(MODEL_KEY_SEPARATOR)
                    set({ provider, model })
                  }} />
              )}
            <TextField label={t('cwd')} value={draft.cwd} placeholder={t('cwdPlaceholder')} onChange={(cwd) => { set({ cwd }) }}
              problem={showProblem && problem !== undefined ? t(problem) : undefined}
              end={workspaces.length === 0 ? undefined : (
                <Menu open={workspaceMenu} onClose={() => { setWorkspaceMenu(false) }} align="end" portal autoFocus
                  items={workspaces.map(workspace => ({
                    id: workspace.path,
                    label: (
                      <span className={css.workspaceItem}>
                        <span>{workspace.title}</span>
                        <span className={css.workspacePath}>{workspace.path}</span>
                      </span>
                    ),
                  }))}
                  onSelect={(cwd) => { setWorkspaceMenu(false); set({ cwd }) }}
                  anchor={(
                    <Tooltip label={t('cwdWorkspaces')} side="top" portal disabled={workspaceMenu}>
                      <Button variant="outline" className={css.pathButton} aria-label={t('cwdWorkspaces')} aria-haspopup="menu"
                        aria-expanded={workspaceMenu} onClick={() => { setWorkspaceMenu(open => !open) }}>
                        <IconFolderOpenOutlineRegular size={16} />
                      </Button>
                    </Tooltip>
                  )} />
              )} />
          </div>
        )
        : <p className={css.hint}>{t('noDispatchDefault')}</p>}
    </section>
  )
}
