/**
 * The page the Connectors tab draws for an official connector the profile does not hold: its icon, title, state,
 * description, Install action, and feature preview.
 */
import { useCallback, type ReactNode } from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PluginTabProps } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import dingtalk from './assets/previews/dingtalk.svg'
import dingtalkZh from './assets/previews/dingtalk.zh.svg'
import feishu from './assets/previews/feishu.svg'
import feishuZh from './assets/previews/feishu.zh.svg'
import linear from './assets/previews/linear.svg'
import linearZh from './assets/previews/linear.zh.svg'
import notion from './assets/previews/notion.svg'
import notionZh from './assets/previews/notion.zh.svg'
import tencentDocs from './assets/previews/tencent-docs.svg'
import tencentDocsZh from './assets/previews/tencent-docs.zh.svg'
import tencentMeeting from './assets/previews/tencent-meeting.svg'
import tencentMeetingZh from './assets/previews/tencent-meeting.zh.svg'
import wecom from './assets/previews/wecom.svg'
import wecomZh from './assets/previews/wecom.zh.svg'
import type { Connector, ConnectorId } from './connectors.ts'
import type { ConnectorStatus } from './connectors-store.ts'
import type { ConnectorsLocaleKey } from './locales.ts'
import css from './ConnectorsTab.module.css'

/**
 * Each connector's feature preview in English and in Chinese, copied from its bundle, whose detail document shows the
 * Chinese one in Chinese and the English one in every other language.
 */
const PREVIEWS: Readonly<Record<ConnectorId, readonly [english: string, chinese: string]>> = {
  'feishu': [feishu, feishuZh], 'wecom': [wecom, wecomZh], 'dingtalk': [dingtalk, dingtalkZh],
  'tencent-meeting': [tencentMeeting, tencentMeetingZh], 'notion': [notion, notionZh],
  'tencent-docs': [tencentDocs, tencentDocsZh], 'linear': [linear, linearZh],
}

/**
 * Show one official connector before its installation, under the crumb the Plugins page draws. Install hands the page's
 * install dialog the connector at the running release, as the connector's row does; once the profile holds the
 * connector, the page leads to the connector's page on Installed instead.
 * @param props - the connector with its icon and state, the release and language, the dictionary, and the Plugins page's callbacks.
 * @returns the page's content.
 */
export function ConnectorPage({ connector, icon, status, version, language, t, install, openPackage }: {
  readonly connector: Connector
  /** The connector's brand icon, as its row shows it. */
  readonly icon: string
  readonly status: ConnectorStatus | undefined
  /** DSH release Install asks for; a build that carries none offers no Install. */
  readonly version: string | undefined
  /** Active interface language. */
  readonly language: string
  readonly t: Translate<ConnectorsLocaleKey>
  readonly install: PluginTabProps['install']
  readonly openPackage: PluginTabProps['openPackage']
}): ReactNode {
  const { id, packageName } = connector
  const title = t(`${id}.title`)
  const [english, chinese] = PREVIEWS[id]
  const installConnector = useCallback((): void => {
    /* v8 ignore next -- the install button renders only once the connector declares a version */
    if (version === undefined) return
    install({ spec: `${packageName}@${version}`, title, version })
  }, [install, packageName, title, version])
  const open = useCallback((): void => { openPackage(packageName) }, [openPackage, packageName])
  return (
    <div data-connector-page={id}>
      <div className={css.pageHead}>
        <span className={css.icon} aria-hidden="true"><img src={icon} width={36} height={36} alt="" /></span>
        {status === 'missing' && version !== undefined
          ? (
            <Button variant="outline" size="sm" aria-label={t('installTitle', { name: title })} onClick={installConnector}>
              {t('install')}
            </Button>
          )
          : null}
        {status === 'installed' || status === 'enabled'
          ? <Button variant="ghost" size="sm" aria-label={t('openTitle', { name: title })} onClick={open}>{t('installed')}</Button>
          : null}
      </div>
      <div className={css.pageMain}>
        <div className={css.pageTitleRow}>
          <h3 className={css.pageTitle}>{title}</h3>
          {status === 'missing' ? <Tag>{t('notInstalled')}</Tag> : null}
        </div>
        <p className={css.pageDescription}>{t(`${id}.description`)}</p>
      </div>
      <img className={css.preview} src={language === 'zh' ? chinese : english} width={640} height={300}
        alt={t('previewTitle', { name: title })} />
    </div>
  )
}
