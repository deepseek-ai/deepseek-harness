/** Shared tasks activity projection and keyed Session panel slot views. */
import type { ReactNode } from 'react'
import type { TeamProjection, TeamTaskView } from '@deepseek-ai/dsh-agent-team/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  SessionPanelActivityItem, SessionPanelActivityItemStatus,
} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { NS, TeamKey } from './locales.ts'
import css from './TeamBoard.module.css'

type VisibleTask = TeamTaskView & { status: Exclude<TeamTaskView['status'], 'deleted'> }

/** Synthetic activity id used when the team projection reports a board failure. */
const TEAM_FAILURE_ACTIVITY_ID = '__team_failure__'

const statusKeys = {
  pending: 'status.pending', in_progress: 'status.in_progress', completed: 'status.completed',
} satisfies Record<VisibleTask['status'], TeamKey>

const activityStatuses = {
  pending: 'waiting', in_progress: 'running', completed: 'done',
} satisfies Record<VisibleTask['status'], SessionPanelActivityItemStatus>

function visibleTasks(team: TeamProjection): VisibleTask[] {
  return team.tasks.filter((task): task is VisibleTask => task.status !== 'deleted')
}

/**
 * Project one Session's `agentTeam` projection into `SessionPanelActivityItem` rows.
 * Pending and blocked tasks both report `waiting`. Shared tasks carry no
 * state-change timestamp on the projection, so each row sets
 * `time: null` and the panel omits elapsed/relative times.
 * @param team - the Session's `agentTeam` projection, or undefined.
 * @param t - `agent-team` dictionary translator.
 * @returns activity items, or an empty array while the team is disabled or empty.
 */
export function teamActivities(team: TeamProjection | undefined, t: TranslateNS<typeof NS>): SessionPanelActivityItem[] {
  if (!team?.enabled) return []
  const rows: SessionPanelActivityItem[] = visibleTasks(team).map((task): SessionPanelActivityItem => {
    const owner = task.ownerName ?? task.ownerId ?? t('unowned')
    const blocked = task.status === 'pending' && !task.ready
    return {
      id: task.id,
      status: activityStatuses[task.status],
      text: task.subject,
      time: null,
      action: { kind: 'expand' },
      details: {
        title: task.subject,
        statusText: blocked ? t('blocked') : t(statusKeys[task.status]),
        description: [t('hover.owner', { name: owner }), ...task.description ? [task.description] : []],
      },
    }
  })
  if (team.failure !== undefined) {
    const message = t('failure', { message: team.failure })
    rows.push({
      id: TEAM_FAILURE_ACTIVITY_ID,
      status: 'attention',
      text: message,
      time: null,
      details: { title: message },
    })
  }
  return rows
}

/** Full props of the shared-tasks expanded item content slot. */
export type TeamTaskContentProps =
  PropsRuntime<'conversation.session.panel.activity.item.content'>
  & PropsLocale<typeof NS>

/**
 * Render one expanded shared task's description and owner line.
 * @param props - activity item id, projection hook, and copy.
 * @returns the expanded task details, or null when absent.
 */
export function TeamTaskContent({ itemId, useProjection, t }: TeamTaskContentProps): ReactNode {
  const team = useProjection('agentTeam')
  const task = team?.enabled === true
    ? visibleTasks(team).find(candidate => candidate.id === itemId)
    : undefined
  if (task === undefined) return null
  const owner = task.ownerName ?? task.ownerId ?? t('unowned')
  return (
    <div className={css.details} data-team-task-details="">
      {task.description && <p className={css.description}>{task.description}</p>}
      <p className={css.owner} data-team-task-owner="">
        <span className={css.ownerLabel}>{t('owner')}: </span>
        <Tooltip label={owner} onlyWhenClipped delayMs={500} portal side="top">
          <span className={css.ownerValue}>{owner}</span>
        </Tooltip>
      </p>
    </div>
  )
}
