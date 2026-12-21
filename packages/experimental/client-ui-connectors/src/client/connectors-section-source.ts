/** Reactive `PluginSectionSnapshot` source combining official connectors and custom MCP servers for the Installed sidebar. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PluginSectionEntry, PluginSectionSnapshot } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { CONNECTOR_ICONS } from './connector-icons.ts'
import { CONNECTORS } from './connectors.ts'
import type { ConnectorsController } from './connectors-store.ts'
import { OFFICIAL_ENTRY_PREFIX, SERVER_ENTRY_PREFIX } from './ConnectorDetail.tsx'
import type { CustomServersController, CustomServersFace } from './custom-servers-store.ts'
import type { ConnectorsLocaleKey } from './locales.ts'

const OWNED_PACKAGES: readonly string[] = CONNECTORS.map(connector => connector.packageName)
const INITIAL_VISIBLE_COUNT = 6

interface CreationActions {
  readonly add: () => void
  readonly import: () => void
}

/** Handle that publishes the Connectors workspace section and attaches/detaches custom MCP servers dynamically. */
export interface ConnectorsSectionSource {
  readonly observable: HostObservable<PluginSectionSnapshot>
  /** Attach or detach the custom MCP servers controller as `remote.connectors` and `remote.mcpManager` appear or leave. */
  setCustomServers(controller: CustomServersController | undefined, face?: CustomServersFace, actions?: CreationActions): void
}

/**
 * Create the Connectors section observable for `ctx.pluginSections.register`.
 * Official connectors and custom servers start loading only when the Plugins page subscribes.
 * @param ctx - the browser plugin context for locale subscriptions.
 * @param t - localized translator for the `connectors` namespace.
 * @param connectors - the official connectors controller.
 * @returns the observable source and custom-servers attachment handle.
 */
export function createConnectorsSectionSource(
  ctx: ClientContext,
  t: (key: ConnectorsLocaleKey, params?: Record<string, string>) => string,
  connectors: ConnectorsController,
): ConnectorsSectionSource {
  const listeners = new Set<() => void>()
  let customController: CustomServersController | undefined
  let customFace: CustomServersFace | undefined
  let creation: CreationActions | undefined
  let offCustom: (() => void) | undefined
  let offBase: (() => void) | undefined
  let dirty = true
  let cached: PluginSectionSnapshot = { label: '', entries: [], ownedPackages: OWNED_PACKAGES }

  const notify = (): void => {
    dirty = true
    for (const listener of [...listeners]) listener()
  }

  const attachCustom = (): void => {
    if (customController === undefined) return
    offCustom = customController.store.subscribe(notify)
    customFace?.ensure()
  }

  const detachCustom = (): void => {
    const off = offCustom
    if (off === undefined) return
    offCustom = undefined
    off()
  }

  const build = (): PluginSectionSnapshot => {
    const connectorState = connectors.store.getSnapshot()
    const officialEntries: PluginSectionEntry[] = CONNECTORS.map(connector => ({
      id: `${OFFICIAL_ENTRY_PREFIX}${connector.id}`,
      label: t(`${connector.id}.title`),
      packageName: connector.packageName,
      enabled: connectorState.connectors[connector.packageName] === 'enabled',
      iconSrc: CONNECTOR_ICONS[connector.id],
    }))
    const customState = customController?.store.getSnapshot()
    const face = customFace
    const actions = creation
    const customAvailable = customState !== undefined && customState.status !== 'unavailable' && face !== undefined && actions !== undefined
    const customEntries: PluginSectionEntry[] = customAvailable
      ? [...customState.servers].reverse().map(server => ({
        id: `${SERVER_ENTRY_PREFIX}${server.id}`,
        label: server.name,
        enabled: server.state !== 'off',
        toggle: {
          checked: server.state !== 'off',
          disabled: server.raw === undefined,
          label: t('custom.enableLabel', { name: server.name }),
          onChange: (next) => { face.toggleServer(server, next) },
        },
      }))
      : []
    return {
      label: t('title'),
      entries: [...customEntries, ...officialEntries],
      ownedPackages: OWNED_PACKAGES,
      initiallyVisibleCount: INITIAL_VISIBLE_COUNT,
      ...(customAvailable
        ? { action: { id: 'add-server', label: t('custom.add'),
          items: [
            { id: 'add-server', label: t('custom.add'), onSelect: actions.add },
            { id: 'import-servers', label: t('import.action'), onSelect: actions.import },
          ],
        } }
        : {}),
    }
  }

  const observable: HostObservable<PluginSectionSnapshot> = {
    getSnapshot: () => {
      if (dirty) {
        cached = build()
        dirty = false
      }
      return cached
    },
    subscribe: (listener) => {
      const wasEmpty = listeners.size === 0
      listeners.add(listener)
      if (wasEmpty) {
        dirty = true
        const offs = [ctx.locale.subscribe(notify), connectors.store.subscribe(notify)]
        offBase = () => { for (const off of offs) off() }
        connectors.face(undefined).ensure()
        attachCustom()
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          detachCustom()
          offBase?.()
          offBase = undefined
          dirty = true
        }
      }
    },
  }

  return {
    observable,
    setCustomServers: (controller, face, actions) => {
      detachCustom()
      customController = controller
      customFace = face
      creation = actions
      if (listeners.size > 0) attachCustom()
      notify()
    },
  }
}
