/** Placeholders for an explicitly requested detail target while Host inventory loads. */
import type { ReactNode } from 'react'
import detail from './UnifiedPluginDetail.module.css'
import page from './PluginManagerPage.module.css'
import css from './PluginDetailSkeleton.module.css'

/**
 * Render non-interactive detail placeholders with one accessible status announcement.
 * @param props.label - localized loading status label.
 * @returns skeleton section matching detail hero, tabs, content, and side rail.
 */
export function PluginDetailSkeleton({ label }: { readonly label: string }): ReactNode {
  const fill = page.skeletonFill
  return (
    <section className={`${detail.detail} ${css.skeleton}`} role="status" aria-label={label} data-plugin-loading>
      <div aria-hidden="true">
        <div className={detail.hero}>
          <div className={detail.identity}>
            <span className={`${detail.icon} ${css.icon} ${fill}`} />
            <div className={detail.headingRow}><span className={`${css.title} ${fill}`} /></div>
            <div className={`${detail.description} ${css.description}`}>
              <span className={`${css.line} ${fill}`} />
              <span className={`${css.line} ${css.short} ${fill}`} />
            </div>
            <div className={detail.actions}>
              <span className={`${css.action} ${css.primaryAction} ${fill}`} />
              <span className={`${css.action} ${fill}`} />
            </div>
          </div>
        </div>
        <div className={detail.sectionNavigation}>
          <div className={`${detail.tabs} ${css.tabs}`}>
            <span className={`${css.tab} ${fill}`} />
            <span className={`${css.tab} ${fill}`} />
            <span className={`${css.tab} ${css.informationTab} ${fill}`} />
          </div>
        </div>
        <div className={`${detail.columns} ${css.columns}`}>
          <div className={detail.main}>
            <span className={`${css.sectionTitle} ${fill}`} />
            <div className={css.paragraph}>
              {[0, 1, 2].map(index => <span key={index} className={`${css.line} ${fill}`} />)}
            </div>
            <span className={`${css.sectionTitle} ${fill}`} />
            <div className={css.paragraph}>
              {[0, 1].map(index => <span key={index} className={`${css.line} ${fill}`} />)}
            </div>
          </div>
          <aside className={`${detail.rail} ${css.rail}`}>
            <div className={css.metadata}>
              <span className={`${css.metadataTitle} ${fill}`} />
              <div className={page.facts}>
                {[0, 1, 2].map(row => (
                  <div key={row} className={css.fact}>
                    <span className={`${css.factLabel} ${fill}`} />
                    <span className={`${css.factValue} ${fill}`} />
                  </div>
                ))}
              </div>
            </div>
          </aside>
        </div>
      </div>
    </section>
  )
}
