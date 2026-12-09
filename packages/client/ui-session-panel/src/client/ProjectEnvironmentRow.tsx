/**
 * The first row of the Environment section: the environment of the Workspace
 * that lists the Session, named by that Workspace's title, with a button that
 * opens its Edit workspace dialog for a reader who may rename the Workspace.
 */
import { useCallback, type ReactNode } from 'react'
import { IconCubeOutlineRegular, IconSettingsOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
// Type-only: pulls the `useWorkspaces` and `useWorkspaceAccess` standard-hook merges.
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { ProjectEnvironmentRowProps } from './slots.ts'
import css from './ProjectEnvironmentRow.module.css'

type RowProps = Pick<ProjectEnvironmentRowProps, 'useWorkspaceAccess' | 'editProject' | 't'> & {
  readonly workspaceId: WorkspaceId
  /** Stored title of the Workspace; an automatic title reads in the reader's language. */
  readonly title: string
}

/** The row of one Workspace; its button renders only while the reader may rename that Workspace. */
function EnvironmentRow({ workspaceId, title, useWorkspaceAccess, editProject, t }: RowProps): ReactNode {
  const editable = useWorkspaceAccess(workspaceId, 'workspace/rename')
  const edit = useCallback((): void => { editProject(workspaceId) }, [editProject, workspaceId])
  const name = workspaceDisplayTitle(title, t('workspace.defaultName'))
  return (
    <div data-session-panel-row="" data-session-panel-environment="">
      <span data-row-part="body">
        <span data-row-part="icon" aria-hidden="true"><IconCubeOutlineRegular size={16} /></span>
        <span data-row-part="content">
          <Tooltip label={`${t('environment.label')}\n${name}`} side="left" delayMs={500}>
            <span tabIndex={0}>{name}</span>
          </Tooltip>
        </span>
      </span>
      {editable && (
        <span data-row-part="menu" className={css.action}>
          <Tooltip label={t('project.edit')} side="bottom" align="end" delayMs={500} portal>
            <button type="button" aria-label={t('project.edit')} onClick={edit}>
              <IconSettingsOutlineRegular size={16} />
            </button>
          </Tooltip>
        </span>
      )}
    </div>
  )
}

/**
 * Render the environment row of the Workspace that lists the Session.
 * @param props - the Session, the Workspace list and access hooks, the dialog request, and copy.
 * @returns the row, or null while no Workspace lists the Session.
 */
export function ProjectEnvironmentRow({
  sessionId, useWorkspaces, useWorkspaceAccess, editProject, t,
}: ProjectEnvironmentRowProps): ReactNode {
  const workspaceId = useWorkspaces(snapshot => snapshot.items.find(item => item.sessionIds.includes(sessionId))?.workspaceId)
  const title = useWorkspaces(snapshot => snapshot.items.find(item => item.sessionIds.includes(sessionId))?.title)
  if (workspaceId === undefined || title === undefined) return null
  return <EnvironmentRow workspaceId={workspaceId} title={title} useWorkspaceAccess={useWorkspaceAccess} editProject={editProject} t={t} />
}
