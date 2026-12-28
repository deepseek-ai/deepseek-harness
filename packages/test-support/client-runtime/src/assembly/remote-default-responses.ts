/**
 * Default responses for every Remote endpoint the web assembly calls while
 * booting and rendering with no sessions, no workspaces, and default settings.
 * The comment above each row names the plugin that calls it; endpoints boot
 * never touches stay absent so a new call fails loud. `$events` is built into
 * `RemoteMock`.
 * @module @deepseek-ai/dsh-client-test-runtime/src/assembly/remote-default-responses
 */
import { ok, openStream, type RemoteTable } from '@deepseek-ai/dsh-remote-mock'

/** Default responses of the boot-time Remote endpoints; a spec loads it first and layers its own table on top. */
export const remoteDefaultResponses: RemoteTable = {
  unary: {
    // api-session-controller `sessions.handleConnected()` on `connection/reset`.
    'session/list': ok({ items: [] }),
    // ui-workspace startup with no entries; first-use initialization is ineligible.
    'workspace/initializeDefault': ok(undefined),
    // The Session panel's folder rows ask on mount; nothing is unavailable unless a case says so.
    'workspace/checkResources': ok({ unavailable: [] }),
    // ui-settings `mirror.ensure()` at apply and again on `connection/reset`.
    'settings/describe': ok({ writable: true, hasDocument: false, namespaces: [] }),
    // remote-connection reads the advertised address when its settings section registers.
    'remoteConnection/status': ok({ url: 'http://localhost:3000/', availability: 'unreachable-host', loginUrlAllowed: true, ticket: 'none', pollIntervalMs: 1000 }),
    'remoteConnection/loginUrl': { ok: false, error: { code: 'remote-connection/token-unavailable', message: 'Token login is not enabled for this Host.', details: {} } },
    // Device Hub reports the available page details after browser presence opens.
    'deviceHub/reportBrowserDetails': ok(undefined),
    // ui-model-selection `ModelDirectoryResolver` constructor.
    'models/catalog': ok({
      default: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      routableProviders: [],
      groups: [],
      failures: [],
    }),
    // ui-agent-preset hero chip and header label on first mount.
    'agentPresets/list': ok({ presets: [] }),
    // cordis-client-runner `ClientCordisInspectRegistry.sync` at apply and on `connection/reset`.
    'dynamicCordisRunner/syncInspectManifest': ok(null),
    // ui-cordis inventory at apply and on `connection/reset`.
    'dynamicCordisRunner/inventory': ok([]),
    // ui-settings-web-search page `readCredential()` when the settings mirror first publishes.
    'credentials/describe': ok({}),
    // ui-settings-web-search page provider options at apply and on `connection/reset`.
    'web/listProviders': ok({ search: [], fetch: [] }),
    // ui-permission-presets `PermissionCatalogDirectory` on its first read for a connection generation.
    'permissionPresets/catalog': ok({ options: [] }),
    // ui-settings-account refreshes details after a stored-grant snapshot.
    'account/getProfile': ok(null),
    'account/getBalance': ok(null),
    // ui-account-notifications notice read and acknowledgement at signing in.
    'accountNotifications/getNotifications': ok(null),
    'accountNotifications/getNotificationContent': ok(null),
    'accountNotifications/reportNotificationEvent': ok(true),
    // cua reads which native Computer Use providers the Host enabled, on every Host and connection.
    'pluginInventory/list': ok({ entries: [] }),
  },
  // Stream endpoints the roster opens later than boot; declared so a spec that forgets the script gets a stream miss.
  streams: [
    // api-session-controller `SessionEventStream.follow` when a Session opens.
    'session/follow',
  ],
  stream: {
    // Product analytics observes the Host policy at boot. Tests opt into reporting explicitly.
    'productAnalytics/watchPolicy': openStream([false]),
    // Device Hub keeps each authenticated page present until its transport closes.
    'deviceHub/presence': openStream([{ hostId: '5964e2cf-4718-499e-ba65-ca4bfba61c33', recognition: null }]),
    'sessionStatus/follow': openStream([{ type: 'baseline', items: [] }]),
    // api-session-controller client `apply`: the control stream's opening baseline, then open.
    'session/control': openStream([{ type: 'baseline', value: { projections: {} } }]),
    // ui-settings-account shares the account snapshot across settings and the sidebar menu.
    'account/watch': openStream([{ type: 'snapshot', state: { status: 'signed-out', attempt: null, links: { usageUrl: 'https://platform.deepseek.com/usage', topUpUrl: 'https://platform.deepseek.com/top_up' } } }]),
    // api-workspace-controller client `apply`: the follow stream's opening baseline, then open.
    'workspace/follow': openStream([{
      type: 'baseline',
      value: { items: [], environments: [], archivedSessionIds: [], pinnedSessionIds: [], capabilities: { sessionDelete: true } },
    }]),
    // api-remote-access client `mountAccess`: the owner's access snapshot, then open.
    'remoteAccess/follow': openStream([{ type: 'baseline', owner: true }]),
    // ui-sidebar-terminal header entry `agent-terminals`: the displayed Session's terminal roster, then open.
    'terminal/watch': openStream([[]]),
    // ui-connector-account `apply`: the registered connector accounts, none in a default composition, then open.
    'connectorAccounts/watch': openStream([{ accounts: [] }]),
    // client-hmr browser `apply`: open without a baseline, so the page keeps the boot graph the harness composed.
    'pluginEvents/follow': openStream(),
  },
}
