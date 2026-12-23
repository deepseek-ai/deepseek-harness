/**
 * Detail pane for the Connectors section of the Installed Plugins workspace: renders an uninstalled official
 * connector through the shared `plugins.detail.shell` Factory, or delegates to `connectors.custom` for creating or
 * editing an MCP server.
 */
import { useRetryNotice } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useEffect, type ReactNode } from 'react'
import type {
  InjectFace, PropsLocale, PropsRenderFactories, PropsRenderSlots, PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import dingtalkPreview from './assets/previews/dingtalk.svg'
import dingtalkPreviewZh from './assets/previews/dingtalk.zh.svg'
import feishuPreview from './assets/previews/feishu.svg'
import feishuPreviewZh from './assets/previews/feishu.zh.svg'
import linearPreview from './assets/previews/linear.svg'
import linearPreviewZh from './assets/previews/linear.zh.svg'
import notionPreview from './assets/previews/notion.svg'
import notionPreviewZh from './assets/previews/notion.zh.svg'
import tencentDocsPreview from './assets/previews/tencent-docs.svg'
import tencentDocsPreviewZh from './assets/previews/tencent-docs.zh.svg'
import tencentMeetingPreview from './assets/previews/tencent-meeting.svg'
import tencentMeetingPreviewZh from './assets/previews/tencent-meeting.zh.svg'
import wecomPreview from './assets/previews/wecom.svg'
import wecomPreviewZh from './assets/previews/wecom.zh.svg'
import { CONNECTOR_ICONS } from './connector-icons.ts'
import { CONNECTORS, type ConnectorId } from './connectors.ts'
import type { ConnectorsFace } from './connectors-store.ts'
import type { CustomServersView } from './CustomServersSection.tsx'

/**
 * Each connector's feature preview in English and in Chinese, copied from its bundle, whose detail document shows the
 * Chinese one in Chinese and the English one in every other language.
 */
const PREVIEWS: Readonly<Record<ConnectorId, readonly [english: string, chinese: string]>> = {
  'feishu': [feishuPreview, feishuPreviewZh],
  'wecom': [wecomPreview, wecomPreviewZh],
  'dingtalk': [dingtalkPreview, dingtalkPreviewZh],
  'tencent-meeting': [tencentMeetingPreview, tencentMeetingPreviewZh],
  'notion': [notionPreview, notionPreviewZh],
  'tencent-docs': [tencentDocsPreview, tencentDocsPreviewZh],
  'linear': [linearPreview, linearPreviewZh],
}

/** Entry id prefix for official connectors. */
export const OFFICIAL_ENTRY_PREFIX = 'official:'
/** Entry id prefix for an existing custom MCP server row. */
export const SERVER_ENTRY_PREFIX = 'server:'

/** Detail props: the Plugins page's section detail owner props, the custom servers slot, factory renderer, dictionary, and face. */
export type ConnectorDetailProps = PropsRuntime<'plugins.section.detail'>
  & PropsRenderSlots<'connectors.custom'>
  & PropsRenderFactories
  & PropsLocale<'connectors'>
  & InjectFace<ConnectorsFace>

function customViewOf(entryId: string): CustomServersView | undefined {
  if (entryId.startsWith(SERVER_ENTRY_PREFIX)) return { kind: 'server', id: entryId.slice(SERVER_ENTRY_PREFIX.length) }
  return undefined
}

/**
 * Render the detail pane for the selected Connectors section entry.
 * @param props - the active entry id, install/selection callbacks, custom servers slot, factory renderer, dictionary, and connectors face.
 * @returns the official connector install view or the custom MCP server editor.
 */
export function ConnectorDetail(props: ConnectorDetailProps): ReactNode {
  const { entryId, install, clearSelection, t, ensure, retry, version, renderSlot, renderFactorySlot } = props
  const state = props.useConnectors(snapshot => snapshot)
  const language = props.useLocale(snapshot => snapshot.active)
  useEffect(() => { ensure() }, [ensure])

  const feedback = useRetryNotice(state.status === 'error' ? t('loadFailed') : undefined, state.status === 'loading', retry)
  const customView = customViewOf(entryId)
  if (customView !== undefined) {
    return (
      <section data-connectors>
        {renderSlot('connectors.custom', { view: customView, clearSelection })}
      </section>
    )
  }

  const connectorId = entryId.startsWith(OFFICIAL_ENTRY_PREFIX) ? entryId.slice(OFFICIAL_ENTRY_PREFIX.length) : undefined
  const connector = CONNECTORS.find(item => item.id === connectorId)
  if (connector === undefined) return null

  const title = t(`${connector.id}.title`)
  const [englishPreview, chinesePreview] = PREVIEWS[connector.id]
  return (
    <section data-connectors data-connector-detail={connector.id}>
      {renderFactorySlot('plugins.detail.shell', {
        iconSrc: CONNECTOR_ICONS[connector.id],
        title,
        statusTag: t('notInstalled'),
        description: t(`${connector.id}.description`),
        notice: feedback.message === undefined ? undefined : {
          message: feedback.message, actionLabel: t('retry'), onAction: feedback.onRetry,
          retryBusy: feedback.retryBusy, retryFailed: feedback.retryFailed,
        },
        primaryAction: version === undefined ? undefined : {
          label: t('install'),
          ariaLabel: t('installTitle', { name: title }),
          icon: 'install',
          onClick: () => { install({ spec: `${connector.packageName}@${version}`, title, version }) },
        },
        preview: {
          src: language === 'zh' ? chinesePreview : englishPreview,
          alt: t('previewTitle', { name: title }),
        },
      })}
    </section>
  )
}
