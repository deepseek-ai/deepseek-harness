/** Brand icons for the official connectors, matching each bundle's declared icon asset. */
import dingtalk from './assets/dingtalk.svg'
import feishu from './assets/feishu.svg'
import linear from './assets/linear.svg'
import notion from './assets/notion.svg'
import tencentDocs from './assets/tencent-docs.svg'
import tencentMeeting from './assets/tencent-meeting.svg'
import wecom from './assets/wecom.svg'
import type { ConnectorId } from './connectors.ts'

/** Each official connector's brand icon URL. */
export const CONNECTOR_ICONS: Readonly<Record<ConnectorId, string>> = {
  'feishu': feishu,
  'wecom': wecom,
  'dingtalk': dingtalk,
  'tencent-meeting': tencentMeeting,
  'notion': notion,
  'tencent-docs': tencentDocs,
  'linear': linear,
}
