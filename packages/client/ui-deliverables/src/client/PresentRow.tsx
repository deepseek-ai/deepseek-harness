/** Present call status and expandable durable result text. */
import { useCallback, useState } from 'react'
import { DisclosureRow, IconDeliverDocRegular, InspectButton } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'
import css from './PresentRow.module.css'

type PresentRowProps = ToolCallViewProps & PropsLocale<typeof NS>

/* v8 ignore next -- Non-expandable rows never invoke DisclosureRow's required toggle callback. */
const noop = (): void => undefined

/** Raw arguments can be partial while a call is streaming. */
function fileNames(raw: string): string {
  let args: unknown
  try { args = JSON.parse(raw) }
  catch { return raw } // Truncated tool JSON remains visible until the call completes.
  if (typeof args !== 'object' || args === null || !('files' in args) || !Array.isArray(args.files)) return raw
  return args.files.flatMap((file: unknown) =>
    typeof file === 'object' && file !== null && 'path' in file && typeof file.path === 'string'
      ? [file.path] : [],
  ).join(', ')
}

/**
 * Render a present call using its recorded arguments and result.
 * @param props - tool call and localized status copy.
 * @returns a status row with a result disclosure.
 */
export function PresentRow(props: PresentRowProps) {
  return props.phase === 'preparing' ? <PreparingPresentRow {...props} /> : <StartedPresentRow {...props} />
}

function PreparingPresentRow({ t }: Extract<PresentRowProps, { phase: 'preparing' }>) {
  return <div data-tool="present" data-state="preparing" aria-label={t('row.preparing')}>
    <DisclosureRow title={t('row.title')} icon={<IconDeliverDocRegular size={14} />}
      open={false} expandable={false} onToggle={noop} running />
  </div>
}

function StartedPresentRow({ block, inspect, t }: Exclude<PresentRowProps, { phase: 'preparing' }>) {
  const settled = 'kind' in block
  const state = !settled ? 'running' : block.error?.code === 'interrupted' ? 'stopped' : block.isError ? 'error' : 'ok'
  const args = (settled ? block.call?.argsRaw : block.argsRaw) ?? ''
  const output = settled ? block.content.map(item => item.type === 'text' ? item.text : JSON.stringify(item)).join('\n') : ''
  const details = output || (settled && block.error ? `${block.error.name}: ${block.error.code}` : '')
  const [expanded, setExpanded] = useState(false)
  const toggleExpanded = useCallback((): void => { setExpanded(value => !value) }, [])
  return <div data-tool="present" data-state={state} data-inspect-scope>
    <DisclosureRow title={t('row.title')}
      icon={<IconDeliverDocRegular size={14} />}
      open={expanded && details !== ''} expandable={details !== ''} expandOnRowClick keepContentWhenOpen
      onToggle={toggleExpanded}
      collapsedContent={<span className={css.summary}><span>{t(`row.${state}`)}</span><span className={css.paths}>{fileNames(args)}</span></span>}>
      <pre className={css.output}>{details}</pre>
      {inspect && <InspectButton label={t('row.inspect')} onClick={inspect} />}
    </DisclosureRow>
  </div>
}
