/** Environment rows naming the Session's folders: its main folder and, behind it, the Workspace's other folders. */
import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { IconFolderCloseRegular, IconWarningTriangleOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { EnvironmentResource } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { abbreviateHomePath, pathPartsOf } from '@deepseek-ai/dsh-util-workspace-path'
import type {} from '@deepseek-ai/dsh-working-directory/types'
import type { ProjectRowProps } from './slots.ts'
import css from './ProjectRow.module.css'
// The badges of the panel: the count beside an activity title, and the attention tone.
import panel from './SessionPanel.module.css'

const ROOT = /^(?:[/\\]|[A-Za-z]:[/\\])$/

/** Tooltip label keys: the folder's role, then whether the Host reported it unavailable. */
const TOOLTIP = {
  main: { available: 'project.label', unavailable: 'project.unavailable' },
  other: { available: 'folder.label', unavailable: 'folder.unavailable' },
} as const

/** One folder as the rows show it. */
interface ShownFolder {
  /** The path, with the Host account home as `~`. */
  readonly shown: string
  readonly name: string
  /** The parent folder; empty for a path without one. */
  readonly parent: string
}

/** Split a folder's path into its name and parent folder, abbreviating the Host account home. */
function folderOf(path: string, home: string | undefined): ShownFolder {
  const shown = abbreviateHomePath(path, home)
  const { directory, name } = pathPartsOf(shown)
  return { shown, name, parent: ROOT.test(directory) ? directory : directory.replace(/[/\\]+$/, '') }
}

/** The folder glyph, or the warning triangle of a folder the Host does not have now. */
function FolderIcon({ unavailable }: { readonly unavailable: boolean }): ReactNode {
  return (
    <span data-row-part="icon" aria-hidden="true">
      {unavailable ? <IconWarningTriangleOutlineRegular size={16} /> : <IconFolderCloseRegular size={16} />}
    </span>
  )
}

type FolderRowProps = Pick<ProjectRowProps, 'sessionId' | 'useContextMenu' | 'renderFactorySlot' | 't'> & {
  readonly path: string
  readonly home: string | undefined
  /** Whether this is the Session's main folder; another folder hangs off the tree line under it. */
  readonly main: boolean
  /** Whether this is the last of the other folders, where the tree line ends. */
  readonly last: boolean
  /** Whether the Host last reported the folder missing or not a folder. */
  readonly unavailable: boolean
}

/** The badge of an unavailable folder, which takes the place of its parent folder. */
function UnavailableBadge({ id, t }: Pick<ProjectRowProps, 't'> & { readonly id?: string }): ReactNode {
  return <span id={id} className={`${panel.badge} ${panel.badgeAttention} ${css.badge}`} data-folder-badge="unavailable">{t('folder.unavailableTag')}</span>
}

/**
 * One folder as its name followed by its parent folder, with its label and full path in the tooltip. An
 * unavailable folder shows a badge in place of the parent folder. The row and its More button open the directory
 * context menu of this folder.
 */
function FolderRow({ sessionId, path, home, main, last, unavailable, useContextMenu, renderFactorySlot, t }: FolderRowProps): ReactNode {
  const { getTriggerProps } = useContextMenu()
  const { shown, name, parent } = folderOf(path, home)
  const target = { kind: 'directory', value: { sessionId, path } } as const
  const kind = main ? { 'data-session-panel-project': '' } : { 'data-session-panel-folder': '' }
  const className = [main ? undefined : css.child, last ? css.last : undefined, unavailable ? css.gone : undefined]
    .filter(part => part !== undefined).join(' ')
  return (
    <div
      {...getTriggerProps(target)}
      {...kind}
      className={className === '' ? undefined : className}
      data-session-panel-row=""
      data-unavailable={unavailable ? '' : undefined}
    >
      <span data-row-part="body">
        <FolderIcon unavailable={unavailable} />
        <span data-row-part="content">
          <Tooltip label={`${t(TOOLTIP[main ? 'main' : 'other'][unavailable ? 'unavailable' : 'available'])}\n${shown}`} side="left" delayMs={500}>
            <span className={unavailable ? `${css.folder} ${css.counted}` : css.folder} tabIndex={0}>
              <span className={css.name}>{name}</span>
              {unavailable
                ? <UnavailableBadge t={t} />
                : parent !== '' && <span className={css.parent}>{parent}</span>}
            </span>
          </Tooltip>
        </span>
      </span>
      <span data-row-part="menu">
        {renderFactorySlot('contextMenu.button', { target, label: main ? t('project.actions') : t('folder.actions', { name }) })}
      </span>
    </div>
  )
}

/**
 * Render the Session's main folder and, behind it, the other folders of its Workspace. The main folder is the
 * directory the Session was created in, so a Session that moved to a worktree still names the folder it started
 * from. While the Session list does not hold the Session, the row names the current working directory, else the
 * Workspace that lists the Session. Paths under the Host account home start with `~`.
 *
 * The other folders are the resources of the Workspace's saved environment apart from the main folder. Without
 * any, the row reads as the folder's name and parent folder. With some, it reads as the name and their count in
 * a badge, and the row is a button that lists them as rows on a tree line under it. Every row opens the
 * directory context menu of its own folder.
 *
 * A folder the Host reported unavailable, missing or not a folder, shows the warning triangle and a badge in
 * place of its parent folder. While one of the other folders is unavailable, the count's badge takes the
 * attention tone and the button's name says how many are. The Host watches no folder: a reader who may call
 * `workspace/checkResources` asks about the shown folders as the rows mount, when the list changes, and whenever
 * the window comes back to the front.
 *
 * Until the reader presses the row, the list is open exactly while one of the other folders is unavailable, so
 * an answer that arrives after the rows mounted opens it and a folder that returns closes it. From the first
 * press the reader's choice holds until the rows mount anew.
 * @param props - Session values, the working directory projection, the list and environment hooks, Host facts, menu bindings, and copy.
 * @returns the rows, or null before the Session's directory is known.
 */
export function ProjectRow({
  sessionId, useProjection, useWorkspaces, useSessions, useHost, useEnvironments, useUnavailableDirectories, useRemoteAccess,
  useContextMenu, renderFactorySlot, checkFolders, t,
}: ProjectRowProps): ReactNode {
  const createdIn = useSessions(snapshot => snapshot.byId[sessionId]?.cwd)
  const current = useProjection('workingDirectory')
  const workspacePath = useWorkspaces(snapshot => snapshot.items.find(item => item.sessionIds.includes(sessionId))?.path)
  const environmentId = useWorkspaces(snapshot => snapshot.items.find(item => item.sessionIds.includes(sessionId))?.defaultEnvironmentId)
  // A directory is the only resource kind; another kind fails the `path` reads below at compile time.
  const resources = useEnvironments(list => list.find(row => row.environmentId === environmentId)?.resources)
  const home = useHost(facts => facts.home)
  const unavailable = useUnavailableDirectories(paths => paths)
  // The check names no Workspace, so the Host decides it on the global resource.
  const mayCheckFolders = useRemoteAccess('workspace/checkResources')
  const { getTriggerProps } = useContextMenu()
  /** What the reader last chose by pressing the row; null until the first press. */
  const [chosen, setChosen] = useState<boolean | null>(null)
  const tagId = useId()
  const path = createdIn ?? current ?? workspacePath
  /** The folders the rows show: the main folder, then the environment's other folders in their order. */
  const folders = useMemo((): readonly EnvironmentResource[] => path === undefined
    ? []
    : [{ kind: 'dir', path }, ...(resources ?? []).filter(resource => resource.path !== path)], [path, resources])
  useEffect(() => {
    if (!mayCheckFolders || folders.length === 0) return undefined
    const check = (): void => { checkFolders(folders) }
    check()
    window.addEventListener('focus', check)
    return () => { window.removeEventListener('focus', check) }
  }, [checkFolders, folders, mayCheckFolders])
  const others = folders.slice(1)
  const unavailableOthers = others.filter(resource => unavailable.has(resource.path)).length
  const expanded = chosen ?? unavailableOthers > 0
  const toggle = useCallback((): void => { setChosen(!expanded) }, [expanded])
  if (path === undefined) return null
  const row = { sessionId, home, useContextMenu, renderFactorySlot, t }
  const mainUnavailable = unavailable.has(path)
  if (others.length === 0) return <FolderRow {...row} path={path} main last={false} unavailable={mainUnavailable} />
  const { shown, name } = folderOf(path, home)
  const label = unavailableOthers > 0
    ? t('project.moreUnavailable', { name, count: others.length, unavailable: unavailableOthers })
    : t('project.more', { name, count: others.length })
  const target = { kind: 'directory', value: { sessionId, path } } as const
  return (
    <>
      {/* The button is the row's tab stop, so the row itself stays out of the tab order. */}
      <div
        {...getTriggerProps(target, { tabIndex: -1 })}
        className={mainUnavailable ? css.gone : undefined}
        data-session-panel-row=""
        data-session-panel-project=""
        data-unavailable={mainUnavailable ? '' : undefined}
      >
        {/* The button's hit area covers the row, so the tooltip is the button's, not the text's. */}
        <Tooltip label={`${t(TOOLTIP.main[mainUnavailable ? 'unavailable' : 'available'])}\n${shown}`} side="left" delayMs={500}>
          <button
            type="button"
            data-row-part="body"
            aria-expanded={expanded}
            aria-label={label}
            // The label replaces the button's text, so the tag is read as its description.
            aria-describedby={mainUnavailable ? tagId : undefined}
            onClick={toggle}
          >
            <FolderIcon unavailable={mainUnavailable} />
            <span data-row-part="content">
              <span className={`${css.folder} ${css.counted}`}>
                <span className={css.name}>{name}</span>
                {mainUnavailable && <UnavailableBadge id={tagId} t={t} />}
                <span
                  className={`${panel.badge} ${unavailableOthers > 0 ? panel.badgeAttention : panel.badgeTotal} ${css.badge}`}
                  data-folder-badge="count"
                  data-attention={unavailableOthers > 0 ? '' : undefined}
                >
                  +{others.length}
                </span>
              </span>
            </span>
          </button>
        </Tooltip>
        <span data-row-part="menu">{renderFactorySlot('contextMenu.button', { target, label: t('project.actions') })}</span>
      </div>
      {expanded && others.map((resource, index) => (
        <FolderRow
          key={resource.path}
          {...row}
          path={resource.path}
          main={false}
          last={index === others.length - 1}
          unavailable={unavailable.has(resource.path)}
        />
      ))}
    </>
  )
}
