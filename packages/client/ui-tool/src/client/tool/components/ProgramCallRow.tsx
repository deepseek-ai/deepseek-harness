/** Header row of a program call: what its sub-calls do, their count, and its description, above the rows it discloses. */
import { useMemo, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  DisclosureRow, IconAgentsOutlineRegular, IconApiOutlineRegular, IconBrowseOutlineRegular,
  IconChecklistOutlineRegular, IconClockOutlineRegular, IconCordisPluginOutlineRegular, IconCursorOutlineRegular,
  IconDeliverDocRegular, IconEditOutlineRegular, IconGlobeOutlineRegular, IconHubOutlineRegular,
  IconQuestionOutlineRegular, IconSearchOutlineRegular, IconSkillOutlineRegular, IconSparkleRegular, TextShimmer,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ToolCallBlock } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ToolTreeProps } from '../../contract/slots.ts'
import { localizeAutoReviewDenial } from '../models/auto-review-denial.ts'
import { programImages } from '../models/program-images.ts'
import { sharedSubCallActivity, type SubCallActivity } from '../models/sub-call-activity.ts'
import { toolRowModel } from '../models/tool-call-model.ts'
import { stateStatus, type ToolRowProps } from './ToolRow.tsx'
import rowCss from './ToolRow.module.css'
import css from './ProgramCallRow.module.css'

const PROGRAM_ICON = <IconHubOutlineRegular size={14} />

/** The generic tool glyph, for an activity whose tools' own rows show it. */
const GENERIC_ACTIVITY_ICON = <IconSparkleRegular size={14} />

/**
 * Leading icon per activity: one representative glyph. Some tools' own rows show another glyph,
 * such as `web_fetch`, `document_*`, `*_goal`, `job_*`, `team_task_*`, and `terminal_*`. The
 * `im_*` rows render the generic row, so the activity that only groups them keeps the generic tool glyph.
 */
const ACTIVITY_ICONS: Record<SubCallActivity, ReactNode> = {
  read: <IconBrowseOutlineRegular size={14} />,
  search: <IconSearchOutlineRegular size={14} />,
  edit: <IconEditOutlineRegular size={14} />,
  commands: <IconApiOutlineRegular size={14} />,
  web: <IconGlobeOutlineRegular size={14} />,
  agents: <IconAgentsOutlineRegular size={14} />,
  plan: <IconChecklistOutlineRegular size={14} />,
  questions: <IconQuestionOutlineRegular size={14} />,
  tasks: <IconClockOutlineRegular size={14} />,
  sessions: <IconSearchOutlineRegular size={14} />,
  computer: <IconCursorOutlineRegular size={14} />,
  browser: <IconCursorOutlineRegular size={14} />,
  messages: GENERIC_ACTIVITY_ICON,
  skills: <IconSkillOutlineRegular size={14} />,
  deliverables: <IconDeliverDocRegular size={14} />,
  plugins: <IconCordisPluginOutlineRegular size={14} />,
}

type ProgramCallRowProps = Pick<ToolRowProps, 't'> & Pick<ToolTreeProps, 'loadImage' | 'renderFactorySlot'> & {
  /** Wire name of the program tool. */
  readonly toolName: string
  readonly block: ToolCallBlock
  /** Whether this row shows its nested rows. */
  readonly expanded: boolean
  /** Whether the reader can close this row; Verbose work details shows it open without a toggle. */
  readonly collapsible: boolean
  /** Opens or closes this row. */
  readonly onToggle: () => void
  /** The program source row and the sub-call rows, mounted only while this row is open. */
  readonly children: ReactNode
}

/**
 * Render the row that names a program call and discloses its nested rows.
 * A call with sub-calls is titled by the activity they share, with that activity's icon, or by
 * the generic tool title when they share none; several sub-calls append their count to that
 * title as text ("×3"), and the description follows. A call without sub-calls is titled by its
 * description, or by the generic tool title when the description has not arrived. A failed or
 * interrupted call shows that state last; a call that Auto mode kept from running keeps its
 * description and shows the failed or stopped state Auto mode left it in. While the row is closed,
 * thumbnails of the images its nested calls read or found follow it, outside its toggle; a narrow container
 * leaves them out beside a failed or interrupted state. Preparation has no disclosure.
 * @param props - Program call stage, open state, and the nested rows.
 * @returns The header row with its nested rows while open.
 */
export function ProgramCallRow({
  t, toolName, block, expanded, collapsible, onToggle, loadImage, renderFactorySlot, children,
}: ProgramCallRowProps) {
  const model = useMemo(() => toolRowModel(toolName, block), [toolName, block])
  // A call Auto mode allowed but did not run is stopped, although its result is an error.
  const state = model.autoReviewDenial === null ? model.state : localizeAutoReviewDenial(model.autoReviewDenial, t).state
  const description = model.summary
  const subCallCount = block.subCalls.length
  const activity = useMemo(() => sharedSubCallActivity(block.subCalls), [block.subCalls])
  let icon: ReactNode = PROGRAM_ICON
  let title = t('tool.title.generic')
  if (subCallCount === 0) {
    if (description !== '') title = description
  } else if (activity !== undefined) {
    icon = ACTIVITY_ICONS[activity]
    title = t(`tool.activity.${activity}`)
  }
  let stateDetail: string | null = null
  if (state === 'error') {
    stateDetail = t('row.failed')
  } else if (state === 'stopped') {
    stateDetail = t('row.stopped')
  }
  // The settled states are visible text; the others are animation only.
  const status = stateDetail === null ? stateStatus(state, t) : null
  const disclosed = state !== 'preparing'
  const open = expanded && disclosed
  const besideState = stateDetail !== null
  const imagePreview = useMemo(() => {
    const images = open ? [] : programImages(block)
    if (images.length === 0) return undefined
    return (
      <span className={css.images} data-beside-state={besideState || undefined}>
        {renderFactorySlot('conversation.images.content', { images, loadImage, align: 'start', inline: true })}
      </span>
    )
  }, [open, block, besideState, renderFactorySlot, loadImage])
  return (
    <div className={css.root} data-program-call={toolName} data-state={state}>
      {status !== null && <span className={rowCss.visuallyHidden}>{status}</span>}
      <DisclosureRow
        titleClassName={subCallCount === 0 ? css.description : undefined}
        icon={icon}
        title={title}
        running={state === 'running' || state === 'preparing'}
        open={open}
        expandable={disclosed && collapsible}
        expandOnRowClick
        keepContentWhenOpen
        onToggle={onToggle}
        headerAccessory={imagePreview}
        collapsedContent={(
          <>
            {subCallCount > 1 && (
              <TextShimmer className={css.count}>{`×${subCallCount}`}</TextShimmer>
            )}
            {subCallCount > 0 && description !== '' && (
              <span className={css.descriptionSeat}>
                <span className={css.descriptionLine}>
                  <span className={rowCss.sep} data-shimmer-decoration aria-hidden />
                  <TextShimmer className={css.description}>{description}</TextShimmer>
                </span>
              </span>
            )}
            {stateDetail !== null && (
              <>
                <span className={rowCss.sep} data-shimmer-decoration aria-hidden />
                <TextShimmer className={clsx(css.detail, state === 'error' && rowCss.errorSummary, state === 'stopped' && rowCss.stoppedSummary)}>
                  {stateDetail}
                </TextShimmer>
              </>
            )}
          </>
        )}
      >
        {children}
      </DisclosureRow>
    </div>
  )
}
