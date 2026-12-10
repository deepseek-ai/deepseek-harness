/** The agent that answers a bot: its dispatcher's preset, model and working directory, or none until the user sets them. */
import { useCallback, useEffect, useState } from 'react'
import { Button, IconFolderOpenOutlineRegular, Menu, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ImBotDispatchView } from '../types.ts'
import type { Translate } from './copy.ts'
import { ChoiceField, TextField, type ChoiceGroup } from './DialogParts.tsx'
import type { DispatchChoices } from './model.ts'
import css from './Dialog.module.css'

/** The dispatcher as a dialog holds it; every field empty means the bot has none. */
export interface DispatchDraft {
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
 * @returns the dialog fields, all empty without a dispatcher.
 */
export function dispatchDraft(dispatch: ImBotDispatchView | undefined): DispatchDraft {
  return {
    agentPreset: dispatch?.agentPreset ?? '', provider: dispatch?.provider ?? '', model: dispatch?.model ?? '',
    cwd: dispatch?.cwd ?? '',
  }
}

/** The draft's fields after trimming. */
function trimmed(draft: DispatchDraft): DispatchDraft {
  return { agentPreset: draft.agentPreset.trim(), provider: draft.provider.trim(), model: draft.model.trim(), cwd: draft.cwd.trim() }
}

/** Whether every field of a draft is empty, so the bot gets no dispatcher. */
function isEmpty(draft: DispatchDraft): boolean {
  return Object.values(trimmed(draft)).every(value => value === '')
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
  if (isEmpty(draft)) return undefined
  const fields = trimmed(draft)
  if (Object.values(fields).some(value => value === '')) return 'dispatchIncomplete'
  return isAbsolutePath(fields.cwd) ? undefined : 'cwdRelative'
}

/**
 * Dispatcher of a valid draft as the Remote takes it.
 * @param draft - a draft without a problem.
 * @returns the trimmed dispatcher, or undefined when every field is empty.
 */
export function dispatchOf(draft: DispatchDraft): ImBotDispatchView | undefined {
  return isEmpty(draft) ? undefined : trimmed(draft)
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
 * Edit the agent that answers a bot: its preset, model and working directory. Leaving every field empty keeps the bot
 * without an agent, so it answers no message until one is set. The preset and model lists come from the Host; a list
 * it cannot report becomes typed text. The working directory can be taken from a known Workspace.
 * @param props - the draft, its change callback, the choice reader and the known Workspaces.
 * @returns the agent fields.
 */
export function DispatchFields({ t, draft, onChange, loadChoices, workspaces, showProblem }: {
  readonly t: Translate
  readonly draft: DispatchDraft
  readonly onChange: (draft: DispatchDraft) => void
  readonly loadChoices: () => Promise<DispatchChoices>
  readonly workspaces: readonly WorkspaceChoice[]
  /** Whether to state an incomplete draft's problem; the dialog sets it once the user tried to continue. */
  readonly showProblem: boolean
}) {
  const [choices, setChoices] = useState<DispatchChoices | undefined>()
  const [workspaceMenu, setWorkspaceMenu] = useState(false)
  useEffect(() => {
    if (choices !== undefined) return
    let current = true
    void loadChoices().then((value) => { if (current) setChoices(value) })
    return () => { current = false }
  }, [loadChoices, choices])
  const set = useCallback((patch: Partial<DispatchDraft>): void => { onChange({ ...draft, ...patch }) }, [draft, onChange])
  const setAgentPreset = useCallback((agentPreset: string): void => { set({ agentPreset }) }, [set])
  const setProvider = useCallback((provider: string): void => { set({ provider }) }, [set])
  const setModel = useCallback((model: string): void => { set({ model }) }, [set])
  const setModelKey = useCallback((key: string): void => {
    const [provider = '', model = ''] = key.split(MODEL_KEY_SEPARATOR)
    set({ provider, model })
  }, [set])
  const setCwd = useCallback((cwd: string): void => { set({ cwd }) }, [set])
  const closeWorkspaceMenu = useCallback((): void => { setWorkspaceMenu(false) }, [])
  const selectWorkspace = useCallback((cwd: string): void => {
    setWorkspaceMenu(false)
    set({ cwd })
  }, [set])
  const toggleWorkspaceMenu = useCallback((): void => { setWorkspaceMenu(open => !open) }, [])
  const problem = dispatchProblem(draft)
  const presetGroups = offered(choices?.presets === undefined ? undefined
    : [{ id: 'presets', label: '', options: choices.presets.map(preset => ({ id: preset.id, label: preset.name })) }])
  const modelGroups = offered(choices?.providers?.map(provider => ({
    id: provider.id, label: provider.name,
    options: provider.models.map(model => ({ id: `${provider.id}${MODEL_KEY_SEPARATOR}${model.id}`, label: model.name })),
  })))
  let modelKey = ''
  if (draft.provider !== '' || draft.model !== '') modelKey = `${draft.provider}${MODEL_KEY_SEPARATOR}${draft.model}`
  return (
    <section className={css.section} aria-label={t('agent')}>
      <h3 className={css.sectionTitle}>{t('agent')}</h3>
      {isEmpty(draft) ? <p className={css.hint}>{t('dispatchLater')}</p> : null}
      <div className={css.group}>
        {presetGroups === undefined
          ? <TextField label={t('agentPreset')} value={draft.agentPreset} onChange={setAgentPreset} />
          : <ChoiceField label={t('agentPreset')} value={draft.agentPreset} groups={presetGroups} placeholder={t('choose')}
            onChange={setAgentPreset} />}
        {modelGroups === undefined
          ? (
            <>
              <TextField label={t('provider')} value={draft.provider} onChange={setProvider} />
              <TextField label={t('model')} value={draft.model} onChange={setModel} />
            </>
          )
          : (
            <ChoiceField label={t('model')} groups={modelGroups} placeholder={t('choose')}
              value={modelKey}
              onChange={setModelKey} />
          )}
        <TextField label={t('cwd')} value={draft.cwd} placeholder={t('cwdPlaceholder')} onChange={setCwd}
          problem={showProblem && problem !== undefined ? t(problem) : undefined}
          end={workspaces.length === 0 ? undefined : (
            <Menu open={workspaceMenu} onClose={closeWorkspaceMenu} align="end" portal autoFocus
              items={workspaces.map(workspace => ({
                id: workspace.path,
                label: (
                  <span className={css.workspaceItem}>
                    <span>{workspace.title}</span>
                    <span className={css.workspacePath}>{workspace.path}</span>
                  </span>
                ),
              }))}
              onSelect={selectWorkspace}
              anchor={(
                <Tooltip label={t('cwdWorkspaces')} side="top" portal disabled={workspaceMenu}>
                  <Button variant="outline" className={css.pathButton} aria-label={t('cwdWorkspaces')} aria-haspopup="menu"
                    aria-expanded={workspaceMenu} onClick={toggleWorkspaceMenu}>
                    <IconFolderOpenOutlineRegular size={16} />
                  </Button>
                </Tooltip>
              )} />
          )} />
      </div>
    </section>
  )
}
