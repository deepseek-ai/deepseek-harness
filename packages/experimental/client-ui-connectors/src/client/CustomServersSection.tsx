/** The custom MCP servers detail view: editing one configured server row. */
import { useCallback, useEffect, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-connector-account/client'
import type { CustomServersFace } from './custom-servers-store.ts'
import { ServerDetail } from './ServerDetail.tsx'
import { draftFromEntry, type ServerDraft } from '../server-form.ts'
import css from './CustomServers.module.css'

/** What the custom servers detail view shows: one server row by id. */
export type CustomServersView = { readonly kind: 'server'; readonly id: string }

/** What `ConnectorDetail` passes: the active server view and selection clearing callback. */
export interface CustomServersOwnerProps {
  readonly view: CustomServersView
  readonly clearSelection: () => void
}

/** Detail props: the active view, selection callback, Factory renderer for OAuth accounts, dictionary, and face. */
export type CustomServersSectionProps = PropsRuntime<'connectors.custom'>
  & PropsRenderFactories
  & PropsLocale<'connectors'>
  & InjectFace<CustomServersFace>

/**
 * Render the editor for one existing custom MCP server.
 * Once a list holds no row the form can read for the named server, a notice takes the page's place.
 * @param props - the view, selection callback, face, dictionary, and Factory renderer.
 * @returns the server page, or null while the profile cannot keep custom servers.
 */
export function CustomServersSection(props: CustomServersSectionProps): ReactNode {
  const { t, view, clearSelection, ensure, retry, save, remove, probe, renderFactorySlot } = props
  const state = props.useCustomServers(snapshot => snapshot)
  useEffect(() => { ensure() }, [ensure])
  const open = state.servers.find(server => server.id === view.id)
  const onSave = useCallback((draft: ServerDraft): Promise<boolean> => {
    /* v8 ignore next -- the form renders only while an existing server row is open */
    if (open === undefined) return Promise.resolve(false)
    return save(draft, open.id)
  }, [open, save])
  const probeOpen = useCallback((): void => {
    /* v8 ignore next -- the probe control renders only for an open server that is on */
    if (open === undefined) return
    probe(open.name)
  }, [open, probe])
  const deleteOpen = useCallback((): void => {
    /* v8 ignore next -- the remove control renders only while a server page is open */
    if (open === undefined) return
    remove(open.id)
    clearSelection()
  }, [open, remove, clearSelection])
  if (state.status === 'unavailable') return null
  const loadError = state.status === 'error'
    ? (
      <p className={css.notice} role="alert">
        {t('custom.loadFailed')}
        <Button variant="ghost" size="sm" className={css.noticeAction} onClick={retry}>{t('retry')}</Button>
      </p>
    )
    : null
  const raw = open?.raw
  if (open === undefined || raw === undefined) {
    // Once a list has arrived, a missing or unreadable row means the server was removed or changed elsewhere.
    return (
      <section className={css.page} data-custom-servers>
        {loadError}
        {state.status === 'ready' ? <p className={css.notice} role="alert">{t('custom.gone')}</p> : null}
      </section>
    )
  }
  // The manager holds only a server that is on, so only that one has an account and a connection to test.
  const running = open.state === 'on' ? open : undefined
  return (
    <section className={css.page} data-custom-servers>
      {loadError}
      <ServerDetail key={open.id} initial={draftFromEntry(open.name, raw)}
        status={open} entry={raw} taken={state.servers.filter(server => server !== open).map(server => server.name)}
        saving={state.saving} t={t}
        account={running === undefined || raw.oauth === undefined
          ? null
          : renderFactorySlot('connector.account', { account: `mcp:${running.name}`, presentation: 'section' })}
        probe={running === undefined ? undefined : state.probes[running.name]}
        onProbe={running === undefined ? undefined : probeOpen}
        onDelete={open.inherited ? undefined : deleteOpen}
        onSave={onSave} />
    </section>
  )
}
