/** Computer Use action row: a localized action label over one logged `cua` call's arguments and result. */
import { DisclosureRow, IconInspectOutlineRegular, IconSparkleRegular, TextShimmer } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { cuaActionModel } from './action-model.ts'
import type { NS } from './locales.ts'
import css from './ActionRow.module.css'

/** Keyed `cua` toolview props plus the action-row locale seat. */
export type CuaActionRowProps = ToolCallViewProps & PropsLocale<typeof NS>

type StartedProps = Exclude<CuaActionRowProps, { phase: 'preparing' }>
type SettledBlock = Extract<CuaActionRowProps, { phase: 'result' }>['block']

/** The generic Tool row's glyph, so a `cua` row keeps its place among other tool calls. */
const ACTION_ICON = <IconSparkleRegular size={14} />

/* v8 ignore next -- Non-expandable rows never invoke DisclosureRow's required toggle callback. */
const noop = (): void => undefined

function firstLine(text: string): string {
  const newline = text.indexOf('\n')
  return newline === -1 ? text : text.slice(0, newline)
}

/** Request JSON as the model wrote it, indented when it parses. */
function formatArguments(argsRaw: string): string {
  try {
    return JSON.stringify(JSON.parse(argsRaw), null, 2)
  } catch (_unparsed) {
    // A call recorded with malformed arguments stays readable as written.
    return argsRaw
  }
}

/** Result content as text: a screenshot shows its name and size, never its attachment JSON. */
function resultText(block: SettledBlock, t: CuaActionRowProps['t']): string {
  const parts = block.content.map((item) => {
    if (item.type === 'text') return item.text
    if (item.type !== 'image') return JSON.stringify(item, null, 2)
    const { attachmentId, name, width, height, bytes } = item.attachment
    return `${name ?? attachmentId} (${t('row.imageSize', { width, height, bytes })})`
  })
  if (parts.length === 0 && block.error !== undefined) parts.push(`${block.error.name}: ${block.error.code}`)
  return parts.join('\n')
}

/**
 * Render one `cua` call as an action label with its arguments and result on expansion.
 * A dispatched or completed call uses the `action.*` label; a failed or stopped
 * call uses the `attempt.*` label and states the outcome in its summary.
 * @param props - Keyed toolview payload and the action-row locale seat.
 * @returns The action row.
 */
export function CuaActionRow(props: CuaActionRowProps) {
  return props.phase === 'preparing' ? <PreparingActionRow {...props} /> : <StartedActionRow {...props} />
}

function PreparingActionRow({ toolName, block, t }: Extract<CuaActionRowProps, { phase: 'preparing' }>) {
  const { kind } = cuaActionModel(block.args)
  return (
    <div className={css.root} data-tool={toolName} data-state="preparing">
      <span className={css.visuallyHidden}>{t('row.preparing')}</span>
      <DisclosureRow
        icon={ACTION_ICON}
        title={kind === undefined ? t('row.title') : t(`action.${kind}`)}
        open={false}
        expandable={false}
        onToggle={noop}
        running
      />
    </div>
  )
}

function StartedActionRow({ toolName, block, inspect, useDisclosure, t }: StartedProps) {
  const { expanded, toggle } = useDisclosure()
  const { kind, detail } = cuaActionModel(block.args)
  const settled = 'kind' in block
  const input = formatArguments((settled ? block.call?.argsRaw : block.argsRaw) ?? '')
  const output = settled ? resultText(block, t) : ''

  let state: 'running' | 'ok' | 'error' | 'stopped' = 'running'
  let summary = detail
  if (settled && block.error?.code === 'interrupted') {
    state = 'stopped'
    summary = t('row.stopped')
  } else if (settled && block.isError) {
    state = 'error'
    const reason = firstLine(output)
    summary = reason === '' ? t('row.failed') : t('row.failedWith', { reason })
  } else if (settled) {
    state = 'ok'
  }
  const incomplete = state === 'error' || state === 'stopped'
  let title = t('row.title')
  if (kind !== undefined) title = incomplete ? t(`attempt.${kind}`) : t(`action.${kind}`)

  const expandable = input !== '' || output !== ''
  const open = expanded && expandable
  return (
    <div className={css.root} data-tool={toolName} data-state={state}>
      {state === 'running' && <span className={css.visuallyHidden}>{t('row.running')}</span>}
      <DisclosureRow
        icon={ACTION_ICON}
        title={title}
        running={state === 'running'}
        open={open}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        onToggle={toggle}
        collapsedContent={summary !== '' && (
          <>
            <span className={css.separator} data-shimmer-decoration aria-hidden />
            <span className={css.summary} data-tone={incomplete ? state : undefined}>
              <TextShimmer>{summary}</TextShimmer>
            </span>
          </>
        )}
      >
        {open && (
          <div className={css.bodyWrap}>
            <div className={css.ioCard}>
              {input !== '' && (
                <div className={css.ioSection}>
                  <span className={css.ioLabel}>{t('row.input')}</span>
                  <span className={css.ioText}>{input}</span>
                </div>
              )}
              {input !== '' && output !== '' && <span className={css.ioDivider} aria-hidden />}
              {output !== '' && (
                <div className={css.ioSection}>
                  <span className={css.ioLabel}>{t('row.output')}</span>
                  <span className={css.ioText} data-error={state === 'error' || undefined}>{output}</span>
                </div>
              )}
            </div>
            {inspect !== undefined && (
              <button type="button" className={css.inspectButton} onClick={inspect}>
                <IconInspectOutlineRegular />
                {t('row.inspect')}
              </button>
            )}
          </div>
        )}
      </DisclosureRow>
    </div>
  )
}
