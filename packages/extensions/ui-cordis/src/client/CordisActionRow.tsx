/** Localized cards for `cordis_stop` and `cordis_undefine`. */

import { IconStopFillRegular, IconTrashOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { cordisActionCard } from './card-model.ts'
import css from './CordisRunRow.module.css'
import { CordisCallHeader } from './CordisCallHeader.tsx'
import { CordisPreparingRow } from './CordisPreparingRow.tsx'

/** Full action-card props composed by the keyed Tool slot. */
export type CordisActionRowProps = ToolCallViewProps & PropsLocale<'cordis'>

/** Render one Stop or Remove call with Cordis-owned localized copy. */
export function CordisActionRow(props: CordisActionRowProps) {
  if (props.phase === 'preparing') {
    const remove = props.toolName === 'cordis_undefine'
    return <CordisPreparingRow {...props}
      icon={remove ? <IconTrashOutlineRegular size={14} /> : <IconStopFillRegular size={14} />}
      title={props.t(remove ? 'row.removeTitle' : 'row.stopTitle')}
      className={css.card} rowClassName={css.row} titleClassName={css.title} />
  }
  return <StartedCordisActionRow {...props} />
}

function StartedCordisActionRow({ callId, toolName, block, inspect, t }: Exclude<CordisActionRowProps, { phase: 'preparing' }>) {
  const card = cordisActionCard(block)
  const remove = toolName === 'cordis_undefine'
  const summary = card.errorSummary ?? card.pluginId ?? callId

  return (
    <div className={css.card} data-tool={toolName} data-state={card.state}>
      <CordisCallHeader
        icon={remove ? <IconTrashOutlineRegular size={14} /> : <IconStopFillRegular size={14} />}
        title={t(remove ? 'row.removeTitle' : 'row.stopTitle')}
        summary={summary}
        failed={card.errorSummary !== null}
        inspect={inspect}
        inspectLabel={t('action.inspect')}
      />
      {card.output !== null && <pre className={css.output}>{card.output}</pre>}
    </div>
  )
}
