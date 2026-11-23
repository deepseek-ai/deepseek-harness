/** Computer Use action row: a localized action label over one logged `cua` call's arguments and result. */
import {
  DisclosureRow, IconCursorOutlineRegular, IconInspectOutlineRegular, IconKeyboardOutlineRegular, IconScreenshotOutlineRegular,
  IconSparkleRegular, IconWindowOutlineRegular, TextShimmer,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { cuaActionModel, type CuaActionKind } from './action-model.ts'
import type { NS } from './locales.ts'
import css from './ActionRow.module.css'

/** Keyed `cua` toolview props plus the action-row locale seat. */
export type CuaActionRowProps = ToolCallViewProps & PropsLocale<typeof NS>

type StartedProps = Exclude<CuaActionRowProps, { phase: 'preparing' }>
type SettledBlock = Extract<CuaActionRowProps, { phase: 'result' }>['block']

const CURSOR = <IconCursorOutlineRegular size={14} />
const KEYBOARD = <IconKeyboardOutlineRegular size={14} />
const SCREENSHOT = <IconScreenshotOutlineRegular size={14} />
const WINDOW = <IconWindowOutlineRegular size={14} />

/** The generic Tool row's glyph, for a call whose method has no label. */
const GENERIC_ICON = <IconSparkleRegular size={14} />

/**
 * Glyph of each action: the cursor for acting on something already on screen,
 * the keyboard for entering content, and the window for finding, opening, or
 * reading an application.
 */
const ACTION_ICONS: Readonly<Record<CuaActionKind, React.JSX.Element>> = {
  click: CURSOR, doubleClick: CURSOR, rightClick: CURSOR, mouseMove: CURSOR, mouseDown: CURSOR, mouseUp: CURSOR,
  drag: CURSOR, scroll: CURSOR, invoke: CURSOR, performAction: CURSOR, selectText: CURSOR,
  typeText: KEYBOARD, paste: KEYBOARD, pressKey: KEYBOARD, keyDown: KEYBOARD, keyUp: KEYBOARD, setValue: KEYBOARD,
  screenshot: SCREENSHOT,
  getCapabilities: WINDOW, listApps: WINDOW, findApps: WINDOW, getApp: WINDOW, launchApp: WINDOW, activate: WINDOW,
  show: WINDOW, listWindows: WINDOW, getState: WINDOW, listActions: WINDOW, getActionSchema: WINDOW,
}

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
 * The label and its glyph are the same in every state; a failed or stopped call replaces the
 * argument excerpt in its summary with the outcome.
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
        icon={kind === undefined ? GENERIC_ICON : ACTION_ICONS[kind]}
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
  const title = kind === undefined ? t('row.title') : t(`action.${kind}`)

  const expandable = input !== '' || output !== ''
  const open = expanded && expandable
  return (
    <div className={css.root} data-tool={toolName} data-state={state}>
      {state === 'running' && <span className={css.visuallyHidden}>{t('row.running')}</span>}
      <DisclosureRow
        icon={kind === undefined ? GENERIC_ICON : ACTION_ICONS[kind]}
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
