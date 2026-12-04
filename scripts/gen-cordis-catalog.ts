/**
 * Generate the per-subsystem Cordis service/event reference regions from the
 * Typert catalog projection. Every harness `ctx.<key>` service and event scope
 * maps to exactly one `docs/subsystems/` page through the curated tables below;
 * the generator injects each page's Cordis API reference between its GENERATED markers —
 * into both language sides of the pair, localizing paired document paths for
 * the Chinese side while retaining every other byte — and re-records a pair's
 * `.i18n.yaml` only when nothing outside the region changed. The
 * projection enforces event modes, JSDoc parameter/return completeness, and
 * signature type-link coverage; the inherited (vendor) tier renders to
 * `docs/cordis-api/inherited.md`. `--check` verifies every generated artifact.
 *
 * Generated regions embed `file:line` source pointers, so inserting lines ABOVE a
 * recorded symbol makes the committed output stale even though nothing about the
 * symbol changed. Regenerate after editing any file this projection records — the
 * failure otherwise surfaces as the "reproduces every committed catalog artifact
 * byte for byte" test failing, which reads like a snapshot regression rather than
 * a missing regeneration.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
  projectCordisCatalog,
  renderInheritedPage,
  renderPageRegion,
  REGION_BEGIN,
  REGION_END,
} from '@deepseek-ai/dsh-typert-generator'
import type { CordisCatalogPolicy } from '@deepseek-ai/dsh-typert-generator'
import { renderCordisCoreApiPages } from './cordis-core-api.ts'
import { contextKeyMap, contextMergeFiles, eventNameList } from './cordis-walk.ts'
import {
  parseTranslationPairingManifest,
  translationPairSourcePredicate,
} from './translation-pairing.ts'
import { rewriteTranslationLinkLocales } from './translation-links.ts'

const root = resolve(import.meta.dirname, '..')
const SUBSYSTEMS_DIR = 'docs/subsystems'
const OUT_INHERITED = 'docs/cordis-api/inherited.md'
const OUT_RUNTIME_API = 'packages/extensions/cordis-host-runner/src/api-catalog.ts'
const OUT_RUNTIME_TYPES = 'packages/extensions/cordis-host-runner/src/api-catalog-types.ts'
const HOST_RUNTIME_FILE_MAX_BYTES = 1024 * 1024

export { REGION_BEGIN, REGION_END }

/**
 * The owning subsystems page for every harness `ctx.<key>` service the
 * projection discovers. Fail-closed both ways: a discovered key absent here
 * and an entry whose key the projection no longer discovers are both hard
 * errors, so the partition can never silently drift from the service API.
 */
export const SERVICE_PAGE: Record<string, string> = {
  headlessStartup: 'boot.md',
  translator: 'translation.md',
  cotTranslation: 'translation.md',
  speechToText: 'voice-input.md',
  speechController: 'voice-input.md',
  textToSpeech: 'read-aloud.md',
  readAloud: 'read-aloud.md',
  otel: 'otel.md',
  productTelemetry: 'product-telemetry.md',
  productAnalytics: 'product-telemetry.md',
  connection: 'web-server.md',
  remoteConnection: 'web-server.md',
  deviceInfo: 'device-info.md',
  'connection.authentication': 'web-server.md',
  pluginManager: 'boot.md',
  actionCards: 'boot.md',
  pluginRecommendations: 'boot.md',
  pluginMarket: 'boot.md',
  connectorAccounts: 'boot.md',
  cliAccounts: 'boot.md',
  connectors: 'boot.md',
  pluginRegistryProbe: 'boot.md',
  configEditor: 'boot.md',
  profileContext: 'boot.md',
  hmr: 'boot.md',
  mcpResources: 'mcp.md',
  agentLoop: 'core.md',
  mcpManager: 'mcp.md',
  mcpClientHost: 'mcp.md',
  mcpAccounts: 'mcp.md',
  agentDefaultModel: 'core.md',
  agentPresets: 'core.md',
  agents: 'core.md',
  approval: 'approval.md',
  officeKit: 'office-kit.md',
  attachments: 'attachment.md',
  shell: 'shell.md',
  shellEnv: 'shell.md',
  sharedTexture: 'shared-texture.md',
  clientModules: 'client-modules.md',
  config: 'client-modules.md',
  ptcRuntime: 'ptc-runtime.md',
  browserUse: 'browser-use.md',
  computerUse: 'computer-use.md',
  cuaAccess: 'computer-use.md',
  cuaPrograms: 'computer-use.md',
  cuaCompanionLauncher: 'computer-use.md',
  commands: 'commands.md',
  compaction: 'compaction.md',
  cordisInspect: 'extensions.md',
  authorization: 'credentials.md',
  deepseekAccount: 'account.md',
  deepseekAuth: 'account.md',
  credentials: 'credentials.md',
  credentialsController: 'credentials.md',
  settingsController: 'settings.md',
  modelController: 'settings.md',
  directoryPicker: 'workspace.md',
  deepseekLlmApiExtensions: 'llm-streaming.md',
  dynamicCordisRunner: 'extensions.md',
  fileUploads: 'attachment.md',
  fileReferences: 'session-reference.md',
  fs: 'filesystem.md',
  goals: 'goal.md',
  schedule: 'schedule.md',
  im: 'im.md',
  imConnector: 'im.md',
  imConnectorController: 'im.md',
  inspector: 'extensions.md',
  webServer: 'web-server.md',
  webApp: 'web-server.md',
  llm: 'llm-streaming.md',
  piAiProviders: 'llm-streaming.md',
  lsp: 'lsp.md',
  messageFeedback: 'feedback.md',
  sessionFeedback: 'feedback.md',
  permissionPresets: 'permission-presets.md',
  planMode: 'plan.md',
  terminals: 'terminal.md',
  sandbox: 'sandbox.md',
  sandboxPolicy: 'sandbox.md',
  ssh: 'ssh.md',
  sessionPersistence: 'persistence.md',
  deepseekChatImport: 'persistence.md',
  sessionQuery: 'session-query.md',
  sessionAutoResume: 'session.md',
  sidechat: 'session.md',
  rewind: 'session.md',
  sessionReferenceResolver: 'session-reference.md',
  sessionProjectionCache: 'session-projection.md',
  sessionProjections: 'session-projection.md',
  workingDirectory: 'working-directory.md',
  worktrees: 'worktrees.md',
  execHosts: 'exec-host.md',
  toolExecHosts: 'tools.md',
  execHostOption: 'tools.md',
  forge: 'forge.md',
  forgePanel: 'forge.md',
  forgeSession: 'forge.md',
  sessionController: 'session.md',
  sessionData: 'session.md',
  sessionStatus: 'web-client.md',
  sessionSkillCatalog: 'skills.md',
  sessions: 'session.md',
  sessionLogDeepSeek: 'session.md',
  settings: 'settings.md',
  sessionTitle: 'session-title.md',
  skills: 'skills.md',
  upstreamSkills: 'skills.md',
  spillStore: 'spill.md',
  storage: 'storage.md',
  storageDomain: 'storage.md',
  remoteConfig: 'boot.md',
  subagentModelSelection: 'subagent.md',
  subagents: 'subagent.md',
  subprocess: 'subprocess.md',
  systemPrompt: 'system-prompt.md',
  jobs: 'jobs.md',
  jobController: 'jobs.md',
  sessionTelemetry: 'session-telemetry.md',
  liveshareShares: 'liveshare.md',
  agentTeams: 'agent-team.md',
  claudeCodeMods: 'claude-code-mods.md',
  tokenMeter: 'token-meter.md',
  toolResultPruner: 'compaction.md',
  tools: 'tools.md',
  typert: 'typert.md',
  typertGateway: 'typert.md',
  remoteAccess: 'typert.md',
  userQuestions: 'user-questions.md',
  web: 'web.md',
  workflowEngine: 'workflow.md',
  webhookRuntime: 'webhook.md',
  workspaceRegistry: 'workspace.md',
  workspaceController: 'workspace.md',
  workspaceFiles: 'workspace.md',
  desktopFiles: 'workspace.md',
  workspaceChanges: 'deliverables.md',
  terminalController: 'workspace.md',
  directoryPickerController: 'workspace.md',
}

/**
 * Context keys declared in `interface Context` merges that the rendering
 * projection cannot see, each with the reason and its documentation owner.
 * The scan that enforces this list reads EVERY `declare module '@deepseek-ai/cordis'`
 * Context merge under `packages/x/x/src/**` — any depth, not only root
 * `index.ts` files with a same-named service class — so a new service can
 * never silently join this blind spot: it either enters {@link SERVICE_PAGE}
 * or names itself here. Client-face keys (the projection analyzes the host
 * face only) name the package README that owns their surface.
 *
 * Three categories remain, and none is a projection gap a scanning rule could
 * close. An OPTIONAL key (`key?: X`) is a value the launcher or boot code
 * installs before the tree mounts, which the analyzer skips by rule because no
 * plugin provides it and `inject` cannot reach it. A client-face key belongs to
 * the browser Context, which this host-face program never sees; the browser
 * surface has its own generated catalog (`scripts/gen-client-catalog.ts`, served
 * to a model as `cordis_runtime_inspect what:"client"`). An experimental
 * service whose package README is its only documentation until it stabilizes
 * declares its key outside the package's top-level modules, so neither a
 * subsystems page nor the model-visible runtime catalog publishes it.
 */
export const SERVICE_WALK_EXEMPTIONS: Record<string, string> = {
  cuaInputPreference: 'profile setting internal to the native Computer Use bundle — packages/experimental/cua/README.md owns its storage and precedence',
  cuaPreviewPreference: 'profile setting internal to the native Computer Use bundle — packages/experimental/cua/README.md owns its storage and the plugins it stops',
  desktopFrameReceiver: 'internal Desktop receiver for the experimental frame-forwarding plugin — packages/experimental/frame-forwarding/README.md owns its availability and lifecycle',
  timeline: 'experimental session data service internal to the bundle — packages/experimental/timeline/README.md owns its behavior',
  contextMenus: 'client-side interface-typed menu registry — packages/client/ui-context-menu/README.md owns the API',
  fileActions: 'client-side interface-typed file actions — packages/client/ui-file-actions/README.md owns the API',
  invocation: 'not a service: per-call accessor (RemoteInvocation | undefined) the Gateway derives for each Remote call — packages/api/gateway/README.md owns the contract',
  webTerminals: 'client-side terminal view models — packages/api/terminal-controller/README.md owns the API',
  appReady: 'not a service: launcher-provided successful-startup signal — packages/boot/cmdline/README.md owns the launcher contract',
  appExit: 'not a service: launcher-provided bounded process-exit callback — packages/boot/cmdline/README.md owns the launcher contract',
  cmdlineArgs: 'not a service: launcher-provided immutable app argument accessor — packages/boot/cmdline/README.md owns the launcher contract',
  launcherSessionQueryPath: 'not a service: launcher-provided boot-context value (string | undefined) — packages/session-query/session-query-sqlite/README.md owns this launcher contract',
  dshHomePath: 'not a service: boot-provided root accessor function (typeof dshHomePath | undefined) for Loader !!js config expressions — packages/boot/app-boot/README.md owns the boot contract',
  dshPath: 'not a service: boot-provided root accessor function (typeof dshPath | undefined) for Loader !!js config expressions — packages/boot/app-boot/README.md owns the boot contract',
  launchEnvironment: 'not a service: launcher-provided root accessor value (LaunchEnvironmentSnapshot | undefined) — packages/util/launch-environment/README.md owns this launcher contract',
  pluginPackages: 'profile-boot-owned package resolver service used by optional consumers — packages/boot/app-boot/README.md owns this internal API',
  fileUpload: 'client-side browser upload service — packages/client/file-upload/README.md owns the API',
  uiRenderer: 'client-side interface-typed browser service — packages/client/ui-renderer/README.md owns the API',
  uiSession: 'client-side Session source adapter — packages/client/ui-session/README.md owns the API',
  uiConversation: 'client-side Conversation registries and assembler — packages/client/ui-conversation/README.md owns the API',
  uiWorkspace: 'client-side Workspace navigation adapter — packages/client/ui-workspace/README.md owns the API',
  settingsSchema: 'client-side schema introspection service — packages/client/ui-settings/README.md owns the API',
  configForms: 'client-side shared entry forms — packages/client/ui-settings/README.md owns the API',
  chatFileMentions: 'client-side slot-contract accessor (ChatFileMentions) — packages/client/ui-chat/README.md owns the API',
  shortcuts: 'client-side interface-typed keyboard service — packages/client/shortcuts/README.md owns the API',
  uiResponsive: 'client-side owner of the useMediaQuery and useMobile standard props — packages/client/ui-responsive/README.md owns the API',
  userQuestionPanels: 'client-side slot-contract accessor (UserQuestionPanels) — packages/client/ui-tool/README.md owns the API',
  commandUi: 'client-side interface-typed browser service — packages/client/ui-commands/README.md owns the API',
  fileDrag: 'client-side file preparation and transfer service — packages/client/ui-file-drag/README.md owns the API',
  feedbackUi: 'client-side feedback dialog service — packages/client/ui-message-feedback/README.md owns the API',
  accountUi: 'client-side shared account state — packages/client/ui-settings-account/README.md owns the API',
  conversation: 'client-side interface-typed browser service — packages/client/ui-conversation/README.md owns the API',
  layout: 'client-side interface-typed browser service — packages/client/ui-layout/README.md owns the API',
  pluginNavigation: 'client-side bundle navigation — packages/client/ui-plugin-manager/README.md owns the API',
  pluginChanges: 'client-side read-only management activity — packages/client/ui-plugin-manager/README.md owns the API',
  accountSignIn: 'client-side account sign-in entry — packages/client/ui-settings-account/README.md owns the API',
  locale: 'client-side interface-typed browser service — packages/client/locale/README.md owns the API',
  modelDirectories: 'client-side interface-typed browser service — packages/client/ui-model-selection/README.md owns the API',
  modules: 'client-side interface-typed browser service — packages/client/modules/README.md owns the API',
  scriptRealms: 'client-side script-environment provider registry — packages/client/script-realm/README.md owns the API',
  remote: 'client-side interface-typed gateway accessor (ClientRemote) — packages/api/gateway/README.md owns the API',
  sessionLogDownload: 'client-side browser download controller — packages/session-query/session-log-export/README.md owns the API',
  inputTriggers: 'client-side interface-typed browser service — packages/client/ui-input-trigger/README.md owns the API',
  slots: 'client-side interface-typed browser service — packages/client/ui-renderer/README.md owns the API',
  theme: 'client-side interface-typed browser service — packages/client/ui-theme/README.md owns the API',
  workspaces: 'client-side interface-typed browser service — packages/api/workspace-controller/README.md owns the API',
  resources: 'client-side resource model (protocol providers, pins, live sources) — packages/client/resources/README.md owns the API',
  sidebarRight: 'client-side right-Sidebar navigation face — packages/client/ui-sidebar-right/README.md owns the API',
  sidebarRightTabs: 'client-side right-Sidebar tab-type registry — packages/client/ui-sidebar-right/README.md owns the API',
  sessionActivities: 'client-side Session activity source registry — packages/client/ui-session-panel/README.md owns the API',
  forgeChanges: 'client-side changes view face for other plugins — docs/subsystems/forge.md#extension-api owns the API',
  documentPreviews: 'client-side document renderer registry — docs/subsystems/sidebar-right.md owns the API',
  frameForwarding: 'experimental Desktop service whose package README is its only documentation until it stabilizes — packages/experimental/frame-forwarding/README.md owns the API',
}

/**
 * The owning subsystems page for every harness event scope (the segment
 * before the first `/`) the projection renders. Fail-closed exactly like
 * {@link SERVICE_PAGE}. Client-face events (`slash/*`, `theme/change`, …) are
 * invisible to the host-face projection and therefore never reach this map;
 * {@link EVENT_WALK_EXEMPTIONS} names each one with its documentation owner.
 */
export const EVENT_SCOPE_PAGE: Record<string, string> = {
  'app-boot': 'boot.md',
  hmr: 'boot.md',
  'plugin-manager': 'boot.md',
  'plugin-market': 'boot.md',
  'agent': 'core.md',
  'agent-loop': 'core.md',
  'agent-preset': 'core.md',
  'api-session': 'session.md',
  'approval': 'approval.md',
  'commands': 'commands.md',
  'connection': 'web-server.md',
  'compaction': 'compaction.md',
  'cordis': 'extensions.md',
  'authorization': 'credentials.md',
  'credentials': 'credentials.md',
  'cua': 'computer-use.md',
  'deepseek-account': 'account.md',
  'domain': 'storage.md',
  'exec-hosts': 'exec-host.md',
  'forge': 'forge.md',
  'fs': 'filesystem.md',
  'goal': 'goal.md',
  'im': 'im.md',
  'schedule': 'schedule.md',
  'llm': 'llm-streaming.md',
  'llm-pi-ai': 'llm-streaming.md',
  'mcp-manager': 'mcp.md',
  'permission-presets': 'permission-presets.md',
  'ptc-runtime': 'ptc-runtime.md',
  'session': 'session.md',
  'timeline': 'session.md',
  'settings': 'settings.md',
  'skills': 'skills.md',
  'subagent': 'subagent.md',
  'system-prompt': 'system-prompt.md',
  'session-telemetry': 'session-telemetry.md',
  'tools': 'tools.md',
  'user-questions': 'user-questions.md',
  'web': 'web.md',
  'webserver': 'web-server.md',
  'workflow': 'workflow.md',
  'workspace': 'workspace.md',
  'working-directory': 'working-directory.md',
  'worktree': 'worktrees.md',
}

/**
 * Event names declared in `interface Events` merges that the rendering
 * projection cannot see, each with the reason and its documentation owner.
 * The mirror of {@link SERVICE_WALK_EXEMPTIONS} for events: an independent
 * scan reads EVERY `declare module '@deepseek-ai/cordis'` Events merge under
 * `packages/x/x/src/**`, so a declared event either renders onto a subsystems
 * page (via {@link EVENT_SCOPE_PAGE}) or names itself here — never vanishes
 * silently. Keys are full event names rather than scopes, so a scope-level
 * exemption cannot mask another declaration in that scope.
 */
export const EVENT_WALK_EXEMPTIONS: Record<string, string> = {
  'account-ui/change': 'client-side account lifecycle signal — packages/client/ui-settings-account/README.md owns the API',
  'account-ui/refresh': 'client-side account refresh signal — packages/client/ui-settings-account/README.md owns the API',
  'workspace/archive-notice': 'client-face archive follow-up copy — packages/client/ui-workspace/README.md owns the API',
  'workspace/archive-followup-failed': 'client-face archive follow-up failure — packages/client/ui-workspace/README.md owns the API',
  'workspace/archive-followup-settled': 'client-face archive follow-up settlement — packages/client/ui-workspace/README.md owns the API',
  'workspace/sessions-archived': 'client-face Workspace archive announcement — packages/client/ui-workspace/README.md owns the API',
  'agent/request': 'deprecated compatibility hook — packages/core/agent/README.md documents migration',
  'command/executed': 'client-face local command acknowledgment — packages/client/ui-commands/README.md owns the API',
  'connection/reset': 'client-face transport signal — packages/api/session-controller/README.md owns the API',
  'locale/change': 'client-face locale switch signal — packages/client/locale/README.md owns the API',
  'slash/input-begin-command': 'client-face slash-input protocol — packages/client/ui-input-trigger/README.md owns the API',
  'slash/input-consume-token': 'client-face slash-input protocol — packages/client/ui-input-trigger/README.md owns the API',
  'slash/input-insert-reference': 'client-face slash-input protocol — packages/client/ui-input-trigger/README.md owns the API',
  'slash/input-insert-text': 'client-face slash-input protocol — packages/client/ui-input-trigger/README.md owns the API',
  'slots/changed': 'client-face slot invalidation signal — packages/client/ui-renderer/README.md owns the API',
  'theme/change': 'client-face theme switch signal — packages/client/ui-theme/README.md owns the API',
}

/**
 * One primary subsystems page per project type used by a generated
 * signature. This stays curated because union names intentionally do not
 * reuse the type-equivalence manifest's map-symbol entries and some symbols
 * appear on more than one page.
 */
export const LINK_MAP: Readonly<Record<string, string>> = {
  CollectedDeviceInfo: '../../packages/host/device-info/README.md#interpret-results',
  RemoteConnectionStatus: 'web-server.md',
  RemoteLoginId: 'web-server.md',
  RemoteLoginTicket: 'web-server.md',
  RemoteLoginState: 'web-server.md',
  AutomationCandidate: 'schedule.md',
  AuthenticationProvider: '../../packages/client/connection/README.md#browser-authentication-and-request-trust',
  PeerId: 'typert.md',
  Principal: 'typert.md',
  PrincipalMap: 'typert.md',
  RemoteAccessResource: 'typert.md',
  RemoteAccessResourceKind: 'typert.md',
  RemoteStream: 'typert.md',
  RemoteUplinkWindow: 'typert.md',
  EventLogOptions: 'otel.md',
  EventLogReporter: 'otel.md',
  SessionLogOptions: 'otel.md',
  SessionLogReporter: 'otel.md',
  OTelEventRecord: 'otel.md',
  OTelEventScalar: 'otel.md',
  ProductTelemetryRecord: 'product-telemetry.md',
  ProductTelemetryScalar: 'product-telemetry.md',
  WorkspaceChangesSummary: 'deliverables.md',
  WorkspaceFileDiff: 'deliverables.md',
  Reload: 'boot.md',
  ProfileReconciliation: 'boot.md',
  PluginInfo: 'boot.md',
  BundleInfo: 'boot.md',
  MarketIndexSummary: 'boot.md',
  MarketListingEntry: 'boot.md',
  MarketQuery: 'boot.md',
  MarketSearchResult: 'boot.md',
  MarketSort: 'boot.md',
  PluginDetail: 'boot.md',
  BundleDetail: 'boot.md',
  NpmFileSource: 'boot.md',
  ChangeResult: 'boot.md',
  InstallBundleOptions: 'boot.md',
  PluginEntryId: 'boot.md',
  BundleRowInfo: 'boot.md',
  PluginInstallCancellation: 'boot.md',
  PluginInstallRequestId: 'boot.md',
  PluginSpecInspection: 'boot.md',
  PluginChange: 'boot.md',
  PluginOperation: 'boot.md',
  PluginInstallLogChunk: 'boot.md',
  PluginInstallProgress: 'boot.md',
  PluginUpdateProgress: 'boot.md',
  PluginUpdateResult: 'boot.md',
  PluginVersionList: 'boot.md',
  ListVersionsOptions: 'boot.md',
  UpdateBundleOptions: 'boot.md',
  PluginRegistries: 'boot.md',
  InspectOptions: 'boot.md',
  ListBundlesOptions: 'boot.md',
  BrowserUseProviderName: 'browser-use.md',
  ComputerUseProviderName: 'computer-use.md',
  CuaApplicationId: 'computer-use.md',
  CuaApplicationGrant: 'computer-use.md',
  CuaPermissionProcess: 'computer-use.md',
  CuaApplicationState: 'computer-use.md',
  CuaSystemPermission: 'computer-use.md',
  CuaSystemPermissionState: 'computer-use.md',
  CuaOperationDispatchedEvent: 'computer-use.md',
  RenderedDocumentBytes: 'office-kit.md',
  OfficeKitRequest: 'office-kit.md',
  OfficeKitResult: 'office-kit.md',
  OfficeImagesRequest: 'office-kit.md',
  OfficeImagesResult: 'office-kit.md',
  OfficeConversionRequest: 'office-kit.md',
  OfficeRecalculationRequest: 'office-kit.md',
  OfficeFileResult: 'office-kit.md',
  OfficeEditorRequest: 'office-kit.md',
  OfficeKitPriority: 'office-kit.md',
  OfficeKitGeneration: 'office-kit.md',
  AddShareSessionsRequest: 'liveshare.md',
  RemoveShareSessionsRequest: 'liveshare.md',
  SetSharePrimarySessionRequest: 'liveshare.md',
  CreatedShare: 'liveshare.md',
  CreateShareRequest: 'liveshare.md',
  ShareSessions: 'liveshare.md',
  OwnerIdentityRequest: 'liveshare.md',
  OwnerIdentityStatus: 'liveshare.md',
  OwnerRelayState: 'liveshare.md',
  OwnerShareList: 'liveshare.md',
  RelayConnectivityView: 'liveshare.md',
  RelayPublishView: 'liveshare.md',
  SetRelayRequest: 'liveshare.md',
  SetShareCapabilitiesRequest: 'liveshare.md',
  ShareAudit: 'liveshare.md',
  ShareAuditRequest: 'liveshare.md',
  ShareCapabilities: 'liveshare.md',
  ShareCapabilityOffers: 'liveshare.md',
  SharePermissions: 'liveshare.md',
  ReconnectShareRequest: 'liveshare.md',
  StopShareRequest: 'liveshare.md',
  StopShareResult: 'liveshare.md',
  TestPublishRequest: 'liveshare.md',
  UpdateSharePermissionsRequest: 'liveshare.md',
  Agent: 'core.md',
  AgentCancelCause: 'core.md',
  AgentFactory: 'core.md',
  AgentHandle: 'core.md',
  ModelSelection: 'core.md',
  AllowedModelRoute: 'subagent.md',
  SubagentModelSelectionSettings: 'subagent.md',
  AgentOptions: 'core.md',
  TurnBoundaryProjection: 'core.md',
  AgentStatus: 'core.md',
  AssistantStreamFrame: 'core.md',
  ContentBlock: 'llm-streaming.md',
  CreateAgentOptions: 'core.md',
  CreateAgentFromDataOptions: 'core.md',
  CreateWorktreeRequest: 'worktrees.md',
  ExecHostHandle: 'exec-host.md',
  ExecHostInfo: 'exec-host.md',
  ExecHostContext: 'exec-host.md',
  ExecHostCopyOptions: 'exec-host.md',
  ExecHostCopyRequest: 'exec-host.md',
  ExecHostCopyResult: 'exec-host.md',
  ExecHostFunction: 'exec-host.md',
  ExecHostHandler: 'exec-host.md',
  ExecHostHandlers: 'exec-host.md',
  ExecHostDefineOptions: 'exec-host.md',
  ExecHostRunner: 'exec-host.md',
  ExecHostTransport: 'exec-host.md',
  ExecHostValue: 'exec-host.md',
  ExecHostCapabilities: 'exec-host.md',
  ExecHostSandboxCapability: 'exec-host.md',
  ExecHostSandbox: 'exec-host.md',
  ExecHostExecSandbox: 'exec-host.md',
  CreatedWorktree: 'worktrees.md',
  CreateWorktreePhase: 'worktrees.md',
  EnterWorktreeRequest: 'worktrees.md',
  EnteredWorktree: 'worktrees.md',
  RestoreWorktreeRequest: 'worktrees.md',
  WorktreeCleanup: 'worktrees.md',
  WorktreeCreation: 'worktrees.md',
  RestoredWorktree: 'worktrees.md',
  ChangeRequestBriefListener: 'forge.md',
  ChangeRequestKnownState: 'forge.md',
  ChangeRequestListener: 'forge.md',
  ChangeRequestWatchOptions: 'forge.md',
  ChangeRequestRef: 'forge.md',
  ChangeRequestSnapshot: 'forge.md',
  ChangeRequestStateChange: 'forge.md',
  ChangeRequestUpdate: 'forge.md',
  ForgeRegistrationHandle: 'forge.md',
  ForgeActionFailure: 'forge.md',
  ForgeLineComment: 'forge.md',
  ForgeReviewRequest: 'forge.md',
  ForgeReviewResult: 'forge.md',
  ForgeBaseBranches: 'forge.md',
  ForgeRemoteBranches: 'forge.md',
  ForgeRemoteDefault: 'forge.md',
  ForgeWorktreeBases: 'forge.md',
  ForgeChangeRequestDiff: 'forge.md',
  ForgeCommit: 'forge.md',
  ForgeCommitList: 'forge.md',
  ForgeReviewData: 'forge.md',
  ForgeReviewWrite: 'forge.md',
  ForgeReviewWriteResult: 'forge.md',
  BranchUpdateMethod: 'forge.md',
  BranchUpdateRequest: 'forge.md',
  ChangeRequestReviewer: 'forge.md',
  ForgeRerunRequest: 'forge.md',
  ForgeReviewerCandidate: 'forge.md',
  ForgeReviewersRequest: 'forge.md',
  ForgeViewedFiles: 'forge.md',
  ForgeViewedRequest: 'forge.md',
  ForgeViewerFilter: 'forge.md',
  ForgeViewerQuery: 'forge.md',
  ForgeViewerList: 'forge.md',
  ForgeViewerSource: 'forge.md',
  AutoMergeRequest: 'forge.md',
  ChangeRequestActivity: 'forge.md',
  ChangeRequestActivityItem: 'forge.md',
  ChangeRequestDescription: 'forge.md',
  ForgeReviewChange: 'forge.md',
  ForgeLens: 'forge.md',
  ForgeLensRequest: 'forge.md',
  ForgeLensFrame: 'forge.md',
  ForgeExtensionState: 'forge.md',
  ForgeCommitRange: 'forge.md',
  ForgeChangeCommits: 'forge.md',
  ForgeFileLayer: 'forge.md',
  ForgeChangeRequestStatesFrame: 'forge.md',
  ForgeReviewFrame: 'forge.md',
  ForgeReviewQuery: 'forge.md',
  ForgeReviewRepository: 'forge.md',
  ForgeReviewCountFrame: 'forge.md',
  ForgeProviderHostsFrame: 'forge.md',
  ForgeReviewChangeRequest: 'forge.md',
  ForgeFailure: 'forge.md',
  ForgeLocalCommits: 'forge.md',
  ForgeLocalDiff: 'forge.md',
  ForgeLocalScope: 'forge.md',
  ForgeLocalWrite: 'forge.md',
  ForgeLocalWriteResult: 'forge.md',
  ForgePanelState: 'forge.md',
  ForgeProvider: 'forge.md',
  ForgeReadiness: 'forge.md',
  ForgeDescription: 'forge.md',
  ForgeRepository: 'forge.md',
  MergeMethod: 'forge.md',
  MergeRequest: 'forge.md',
  SessionChangeRequest: 'forge.md',
  SessionChangeRequestsListener: 'forge.md',
  ForgeCommandRule: 'forge.md',
  GenerateOptions: 'llm-streaming.md',
  Inbox: 'core.md',
  InboxItem: 'core.md',
  InboxPlacement: 'core.md',
  InspectorJsonValue: 'extensions.md',
  MessageId: 'llm-streaming.md',
  ResumeAgentOptions: 'core.md',
  SettleReason: 'core.md',
  AdapterRegistrationHandle: 'llm-streaming.md',
  DirectoryRegistrationHandle: 'llm-streaming.md',
  DeepSeekLlmApiExtensionMap: 'llm-streaming.md',
  DeepSeekLlmApiExtensionProvider: 'llm-streaming.md',
  DeepSeekLlmApiExtensionRequest: 'llm-streaming.md',
  DeepSeekLlmApiHeaderMap: 'llm-streaming.md',
  DeepSeekLlmApiHeaderProvider: 'llm-streaming.md',
  DeepSeekLlmApiHeaderRequest: 'llm-streaming.md',
  LlmCallConfig: 'llm-streaming.md',
  PiAiRequestHeaderContext: 'llm-streaming.md',
  PiAiProviderProfile: 'llm-streaming.md',
  PiAiProviderRegistration: 'llm-streaming.md',
  ConfigureCall: 'llm-streaming.md',
  LlmModelContext: 'llm-streaming.md',
  LlmModelReasoningInfo: 'llm-streaming.md',
  LlmResolvedModelInfo: 'llm-streaming.md',
  LlmFailure: 'llm-streaming.md',
  LlmImageRequestPricing: 'llm-streaming.md',
  LlmModelInfo: 'llm-streaming.md',
  LlmProviderInfo: 'llm-streaming.md',
  LlmConfigurableProvider: 'llm-streaming.md',
  LlmNativeAuth: 'llm-streaming.md',
  LlmModelDiscoveryRequest: 'llm-streaming.md',
  LlmDiscoveredModel: 'llm-streaming.md',
  ResolvedRetryPolicy: 'llm-streaming.md',
  Message: 'llm-streaming.md',
  MessageSource: 'llm-streaming.md',
  MessageFeedbackDeleteRequest: 'feedback.md',
  MessageFeedbackDeleteResult: 'feedback.md',
  MessageFeedbackDeleteValue: 'feedback.md',
  MessageFeedbackFailure: 'feedback.md',
  MessageFeedbackItem: 'feedback.md',
  SessionFeedbackRecordRequest: 'feedback.md',
  SessionFeedbackRecordResult: 'feedback.md',
  MessageFeedbackListRequest: 'feedback.md',
  MessageFeedbackListResult: 'feedback.md',
  MessageFeedbackListValue: 'feedback.md',
  MessageFeedbackNoteBlank: 'feedback.md',
  MessageFeedbackNoteTooLarge: 'feedback.md',
  MessageFeedbackPutRequest: 'feedback.md',
  MessageFeedbackPutResult: 'feedback.md',
  MessageFeedbackRating: 'feedback.md',
  MessageFeedbackRejected: 'feedback.md',
  MessageFeedbackSuccess: 'feedback.md',
  MessageFeedbackTargetNotFound: 'feedback.md',
  MessageFeedbackVersion: 'feedback.md',
  MessageFeedbackVersionConflict: 'feedback.md',
  UserMessage: 'session.md',
  ApiSessionAgentResult: 'session.md',
  PreStepDecision: 'core.md',
  PreStepContext: 'core.md',
  RequestErrorAction: 'core.md',
  RequestFailureContext: 'core.md',
  PreparedReferencedMessage: 'session-reference.md',
  FileReferenceCandidate: 'session-reference.md',
  SessionReferenceCandidate: 'session-reference.md',
  SessionReferenceMentionCandidate: 'session-reference.md',
  SessionReferenceInput: 'session-reference.md',
  SessionAttachmentRequest: 'session.md',
  SessionAttachmentValue: 'session.md',
  SessionCancelRequest: 'session.md',
  SessionCancelValue: 'session.md',
  SessionControlFrame: 'session.md',
  SessionCreateRequest: 'session.md',
  SessionCreateValue: 'session.md',
  SessionEvent: 'session.md',
  SessionFollowFrame: 'session.md',
  SessionFollowRequest: 'session.md',
  SessionForkRequest: 'session.md',
  SessionForkValue: 'session.md',
  SessionId: 'core.md',
  SessionLogOffset: 'session.md',
  SessionSeq: 'session.md',
  SessionSeqCursor: 'session.md',
  OptionalSessionSeq: 'session.md',
  SessionListRequest: 'session.md',
  SessionListValue: 'session.md',
  ModelCatalog: 'settings.md',
  DesktopFileOpenRequest: 'workspace.md',
  DesktopFileOpenValue: 'workspace.md',
  NativeFileApplication: 'workspace.md',
  SessionModels: 'session.md',
  SessionModelsRequest: 'session.md',
  SessionPage: 'session.md',
  SessionPageRequest: 'session.md',
  SessionEventsPage: 'session.md',
  SessionEventFrame: 'session.md',
  SessionObserveEventRequest: 'session.md',
  SessionProjectionFrame: 'session.md',
  SessionProjectionChange: 'session.md',
  SessionState: 'session.md',
  SessionStateRequest: 'session.md',
  SessionWaitRequest: 'session.md',
  SessionWaitValue: 'session.md',
  PendingRemoteEventInfo: 'typert.md',
  SessionPromptRequest: 'session.md',
  SessionPromptValue: 'session.md',
  SessionRenameRequest: 'session.md',
  SessionRenameValue: 'session.md',
  SessionRespondReceipt: 'session.md',
  SessionRespondRequest: 'session.md',
  SessionSearchValue: 'session.md',
  SessionSelectModelRequest: 'session.md',
  SessionSelectModelValue: 'session.md',
  SessionSummary: 'session.md',
  SessionMessageProjection: 'session.md',
  SessionUpdateQueueRequest: 'session.md',
  SessionUpdateQueueValue: 'session.md',
  EncodedFileUploadRequest: 'attachment.md',
  AgentResolver: 'attachment.md',
  PromptFileBinding: 'attachment.md',
  FileUploadReceiptId: 'attachment.md',
  FileUploadValue: 'attachment.md',
  ImageUploadValue: 'attachment.md',
  StagedAttachment: 'attachment.md',
  SessionStartSource: 'core.md',
  ToolCallId: 'core.md',
  SessionLogSnapshot: 'session-query.md',
  SessionSurfaceSnapshot: 'session-query.md',
  ApprovalOutcome: 'approval.md',
  ApprovalPolicy: 'approval.md',
  ApprovalRequest: 'approval.md',
  ApprovalRequestEvent: 'approval.md',
  ApprovalService: 'approval.md',
  AskUserQuestionRequestEvent: 'user-questions.md',
  AdmittedPromptContentPart: 'attachment.md',
  AttachmentAdmissionPart: 'attachment.md',
  AttachmentError: 'attachment.md',
  EncodedFileAttachment: 'attachment.md',
  EncodedImageAttachment: 'attachment.md',
  FileAttachmentRef: 'attachment.md',
  SaveFileAttachment: 'attachment.md',
  SaveFileStreamAttachment: 'attachment.md',
  ImageAttachmentAccess: 'llm-streaming.md',
  ImageAttachmentRef: 'attachment.md',
  ImageRequestTarget: 'attachment.md',
  ProjectedDimensions: 'attachment.md',
  PromptContentPart: 'attachment.md',
  RequestImageAttachment: 'attachment.md',
  SaveImageAttachment: 'attachment.md',
  StoredImageAttachment: 'attachment.md',
  ShellExecRequest: 'shell.md',
  ShellExecSpec: 'shell.md',
  ShellExecution: 'shell.md',
  ShellProcess: 'shell.md',
  ShellPromotionOffer: 'shell.md',
  ShellRunResult: 'shell.md',
  ShellDialect: 'shell.md',
  ShellProgram: 'shell.md',
  ExecutionEnvironmentSnapshot: 'otel.md',
  ShellImplementation: 'otel.md',
  SharedTextureClaim: 'shared-texture.md',
  DshEnvironment: 'subprocess.md',
  SubprocessHandle: 'subprocess.md',
  SubprocessOutcome: 'subprocess.md',
  SubprocessOutputRead: 'subprocess.md',
  SubprocessOutputReader: 'subprocess.md',
  SubprocessSpawnSpec: 'subprocess.md',
  SubprocessTerminalHandle: 'subprocess.md',
  SubprocessTerminalEnvironment: 'subprocess.md',
  SubprocessTerminalSpawnSpec: 'subprocess.md',
  PtcRuntime: 'ptc-runtime.md',
  PtcRunRequest: 'ptc-runtime.md',
  PtcRunSpec: 'ptc-runtime.md',
  PtcRunSandbox: 'ptc-runtime.md',
  PtcRunResult: 'ptc-runtime.md',
  CompactionResult: 'compaction.md',
  CompactionTrigger: 'compaction.md',
  PruneResult: 'compaction.md',
  FileReadOutcome: 'filesystem.md',
  FsDirEntry: 'filesystem.md',
  FsDeleteOutcome: 'filesystem.md',
  FsMoveOutcome: 'filesystem.md',
  FsMoveSourceFailure: 'filesystem.md',
  PatchHunk: 'filesystem.md',
  FsEditOutcome: 'filesystem.md',
  FsEditRequest: 'filesystem.md',
  FsInfo: 'filesystem.md',
  FsObservation: 'filesystem.md',
  FsPathInfo: 'filesystem.md',
  FsObservationActor: 'filesystem.md',
  FsTarget: 'filesystem.md',
  FsVersion: 'filesystem.md',
  FsWriteIntent: 'filesystem.md',
  FsWriteBytesOutcome: 'filesystem.md',
  FsWriteOutcome: 'filesystem.md',
  CreateGoalRequest: 'goal.md',
  EditGoalRequest: 'goal.md',
  GoalBlockReason: 'goal.md',
  GoalActivationChanged: 'goal.md',
  GoalChanged: 'goal.md',
  GoalRef: 'goal.md',
  GoalView: 'goal.md',
  ScheduleId: 'schedule.md',
  ScheduleCatalogEntry: 'schedule.md',
  ScheduleDeliveryReceipt: 'schedule.md',
  ScheduleDeliveryRecord: 'schedule.md',
  ScheduleDeliveryHistoryRequest: 'schedule.md',
  ScheduleDeliveryHistoryResult: 'schedule.md',
  ScheduleCreateRequest: 'schedule.md',
  ScheduleListRequest: 'schedule.md',
  ScheduleDeleteResult: 'schedule.md',
  ScheduleDeleteInactiveResult: 'schedule.md',
  ImActivity: 'im.md',
  ImActivityChange: 'im.md',
  ImApi: 'im.md',
  ImBinding: 'im.md',
  ImButtonEvent: 'im.md',
  ImChat: 'im.md',
  ImChatKey: 'im.md',
  ImCheckEvent: 'im.md',
  ImCommand: 'im.md',
  ImComposition: 'im.md',
  ImBot: 'im.md',
  ImBotId: 'im.md',
  ImBotInput: 'im.md',
  ImBotPatch: 'im.md',
  ImBotCreateRequest: 'im.md',
  ImBotReadinessView: 'im.md',
  ImBotUpdateRequest: 'im.md',
  ImBotView: 'im.md',
  ImConnectorSnapshot: 'im.md',
  ImProvisionFrame: 'im.md',
  ImProvisionStart: 'im.md',
  ImBotState: 'im.md',
  ImConnectorPlatform: 'im.md',
  ImBotReadiness: 'im.md',
  ImProvisionRequest: 'im.md',
  ImConfig: 'im.md',
  ImDelivery: 'im.md',
  ImDeliveryMode: 'im.md',
  ImEventDelivery: 'im.md',
  ImFormatOptions: 'im.md',
  ImHistory: 'im.md',
  ImMessage: 'im.md',
  ImMessageEvent: 'im.md',
  ImMessageKey: 'im.md',
  ImOutcome: 'im.md',
  ImOutgoing: 'im.md',
  ImOutputIO: 'im.md',
  ImOutputRenderer: 'im.md',
  ImOutputs: 'im.md',
  ImReactionEvent: 'im.md',
  ImSegment: 'im.md',
  ImSelectEvent: 'im.md',
  ImSendOptions: 'im.md',
  ImSendResult: 'im.md',
  ImService: 'im.md',
  ImSessionFilter: 'im.md',
  ImSessionRecord: 'im.md',
  ImSessions: 'im.md',
  ImSessionSpec: 'im.md',
  ImSourceConfig: 'im.md',
  ImSourceId: 'im.md',
  ImStatus: 'im.md',
  ImTurnOutput: 'im.md',
  ScheduleRecord: 'schedule.md',
  ScheduleEditResult: 'schedule.md',
  ScheduleListResult: 'schedule.md',
  ScheduleRunResult: 'schedule.md',
  ScheduleViewResult: 'schedule.md',
  ScheduleViewRequest: 'schedule.md',
  SchedulePatch: 'schedule.md',
  ScheduleEditRequest: 'schedule.md',
  ScheduleRunRequest: 'schedule.md',
  ScheduleConflictResult: 'schedule.md',
  ScheduleSessionCreateSpec: 'schedule.md',
  ScheduleTarget: 'schedule.md',
  ScheduleTargetRequest: 'schedule.md',
  DailyInput: 'schedule.md',
  DailyScheduleRecord: 'schedule.md',
  RecurringScheduleRecord: 'schedule.md',
  LegacyScheduleRecord: 'schedule.md',
  CreateGoalResult: 'goal.md',
  CommandDefinition: 'commands.md',
  CommandDescriptor: 'commands.md',
  CommandFileReceiptResolver: 'commands.md',
  CommandId: 'commands.md',
  CommandResult: 'commands.md',
  CommandSubmitAttachment: 'commands.md',
  CommandSurface: 'commands.md',
  LspProvider: 'lsp.md',
  LspQueryRequest: 'lsp.md',
  LspQueryResult: 'lsp.md',
  LlmAdapter: 'llm-streaming.md',
  PreparedLlmCall: 'llm-streaming.md',
  PreparedDeepSeekLlmApiExtensions: 'llm-streaming.md',
  LlmRuntime: 'llm-streaming.md',
  StreamChunk: 'llm-streaming.md',
  SkillProviderControl: 'skills.md',
  SessionConstructionOptions: 'persistence.md',
  SessionHeader: 'persistence.md',
  SessionHeaderMeta: 'persistence.md',
  SessionLocation: 'persistence.md',
  SessionPreparation: 'persistence.md',
  SessionAccess: 'persistence.md',
  SessionHandle: 'persistence.md',
  SessionPersistenceCreateOptions: 'persistence.md',
  SessionPersistenceOpenOptions: 'persistence.md',
  SessionPersistenceStatOptions: 'persistence.md',
  SessionPersistenceListOptions: 'persistence.md',
  SessionPersistenceSnapshot: 'persistence.md',
  SessionInspection: 'persistence.md',
  SessionStorageMetadata: 'persistence.md',
  ConfinedArgv: 'sandbox.md',
  SandboxExecutionPolicy: 'sandbox.md',
  SandboxMode: 'sandbox.md',
  SandboxPolicy: 'sandbox.md',
  SandboxRunner: 'sandbox.md',
  SandboxBackendDescription: 'sandbox.md',
  TerminalBackend: 'terminal.md',
  TerminalReadRequest: 'terminal.md',
  TerminalReadResult: 'terminal.md',
  TerminalSendOperation: 'terminal.md',
  TerminalSendRequest: 'terminal.md',
  TerminalSessionId: 'terminal.md',
  TerminalSessionSnapshot: 'terminal.md',
  TerminalSignal: 'terminal.md',
  TerminalSignalResult: 'terminal.md',
  TerminalSpawnRequest: 'terminal.md',
  TerminalSpawnResult: 'terminal.md',
  SandboxPolicyRequest: 'sandbox.md',
  SshConnection: 'ssh.md',
  SshStreamEndpoint: 'ssh.md',
  ScopeKey: 'scope.md',
  Scoped: 'scope.md',
  EpochHeader: 'session.md',
  Session: 'session.md',
  CheckSessionLogResult: 'session.md',
  SessionData: 'session.md',
  SessionDataCreateOptions: 'session.md',
  SessionDataReadOptions: 'session.md',
  SessionDataWriteOptions: 'session.md',
  ReadonlySessionData: 'session.md',
  SessionStateDefinition: 'session.md',
  SessionStateRegistration: 'session.md',
  SessionStateRegistrationResult: 'session.md',
  SessionStateEntry: 'session.md',
  SessionStateKeySelection: 'session.md',
  SessionStateSnapshot: 'session.md',
  BuildForkCreationResult: 'session.md',
  SessionForkMeta: 'session.md',
  SessionForkOptions: 'session.md',
  SessionEventMap: 'session.md',
  TurnEndReason: 'session.md',
  TurnTrigger: 'session.md',
  SessionEventReadRequest: 'session-query.md',
  SessionEventRecord: 'session-query.md',
  SessionEventResultFilter: 'session-query.md',
  SessionEventSearchDocument: 'session-query.md',
  SessionEventSearchHit: 'session-query.md',
  SessionEventSearchPage: 'session-query.md',
  SessionEventSearchRequest: 'session-query.md',
  SessionEventTrace: 'session-query.md',
  SessionEventTraceObservation: 'session-query.md',
  SessionEventTraceRequest: 'session-query.md',
  SessionEventWindow: 'session-query.md',
  SessionLineageTrace: 'session-query.md',
  SessionListMetadata: 'session-query.md',
  SessionObservation: 'session-query.md',
  SessionObservationOptions: 'session-query.md',
  SessionRecord: 'session-query.md',
  SessionResultFilter: 'session-query.md',
  SessionSearchExecContext: 'session-query.md',
  SessionSearchHit: 'session-query.md',
  SessionSearchPage: 'session-query.md',
  SessionSearchRequest: 'session-query.md',
  SessionTitleObservation: 'session-query.md',
  SessionTitleObservationResult: 'session-query.md',
  SessionReadState: 'web-client.md',
  SessionReadAction: 'web-client.md',
  SessionReadFrame: 'web-client.md',
  SessionTitleProvider: 'session-title.md',
  SessionTitleSnapshot: 'session-title.md',
  SkillCandidate: 'skills.md',
  SkillCatalogSnapshot: 'skills.md',
  SkillDefinition: 'skills.md',
  SkillLookupOptions: 'skills.md',
  SkillProvider: 'skills.md',
  SkillProviderObservation: 'skills.md',
  SkillRegistration: 'skills.md',
  SkillViewOptions: 'skills.md',
  SkillSummary: 'skills.md',
  SaveTextSpill: 'spill.md',
  SpillRef: 'spill.md',
  ContinuableCreateRequest: 'subagent.md',
  ContinuableCreateSpec: 'subagent.md',
  SubagentActivation: 'subagent.md',
  SubagentActivationSpec: 'subagent.md',
  AgentMessageSource: 'subagent.md',
  SubagentCapacity: 'subagent.md',
  SubagentCatalogEntry: 'subagent.md',
  SubagentCatalogState: 'subagent.md',
  SessionLogUploadRequest: 'session.md',
  SessionLogUploadExclusion: 'session.md',
  SessionProjectionsRequest: 'session.md',
  SessionProjectionsValue: 'session.md',
  SubagentDescendantListEntry: 'subagent.md',
  SubagentSendMessageOptions: 'subagent.md',
  SubagentInterruptAuthority: 'subagent.md',
  SubagentInterruptReceipt: 'subagent.md',
  SubagentListEntry: 'subagent.md',
  SubagentMemberNames: 'subagent.md',
  SubagentPromptReceipt: 'subagent.md',
  SubagentPromptRequest: 'subagent.md',
  SubagentSelectModelRequest: 'subagent.md',
  SubagentSelectModelReceipt: 'subagent.md',
  SubagentProvider: 'subagent.md',
  SubagentRun: 'subagent.md',
  SubagentRuntime: 'subagent.md',
  SubagentStartRequest: 'subagent.md',
  AssembleContext: 'system-prompt.md',
  PromptContext: 'system-prompt.md',
  PromptContextOrderName: 'system-prompt.md',
  SystemUpdate: 'system-prompt.md',
  PromptSection: 'system-prompt.md',
  PromptSectionOrderName: 'system-prompt.md',
  SystemPrompt: 'system-prompt.md',
  ToolProviderResult: 'system-prompt.md',
  JobId: 'jobs.md',
  JobKillRequest: 'jobs.md',
  JobKillValue: 'jobs.md',
  JobFollowFrame: 'jobs.md',
  JobFollowRequest: 'jobs.md',
  JobListFrame: 'jobs.md',
  JobListRequest: 'jobs.md',
  JobRead: 'jobs.md',
  JobView: 'jobs.md',
  JobChunk: 'jobs.md',
  JobSpec: 'jobs.md',
  JobHandle: 'jobs.md',
  JobHooks: 'jobs.md',
  JobOutcome: 'jobs.md',
  JobOutputSource: 'jobs.md',
  JobSourceRead: 'jobs.md',
  JobOutputRead: 'jobs.md',
  JobAppendOptions: 'jobs.md',
  JobChannel: 'jobs.md',
  JobEvent: 'jobs.md',
  JobEventFilter: 'jobs.md',
  JobEventListener: 'jobs.md',
  JobEvents: 'jobs.md',
  JobSettleCause: 'jobs.md',
  SpeechDownloadFailure: 'voice-input.md',
  SpeechPreparationState: 'voice-input.md',
  SpeechPreparationOptions: 'voice-input.md',
  SpeechPreparationStep: 'voice-input.md',
  SpeechPreparationStepKind: 'voice-input.md',
  SpeechProviderView: 'voice-input.md',
  SpeechSetupEstimate: 'voice-input.md',
  SpeechSelection: 'voice-input.md',
  SpeechSelectionPatch: 'voice-input.md',
  SpeechSnapshot: 'voice-input.md',
  SpeechPreparation: 'voice-input.md',
  SpeechProvider: 'voice-input.md',
  SpeechProviderId: 'voice-input.md',
  SpeechProviderInfo: 'voice-input.md',
  SpeechInput: 'voice-input.md',
  SpeechRequest: 'voice-input.md',
  TranslationProvider: 'translation.md',
  TranslationRequest: 'translation.md',
  TranslationSpec: 'translation.md',
  CotTranslationPreferences: 'translation.md',
  CotTranslationSnapshot: 'translation.md',
  TranslationError: 'translation.md',
  TranslationErrorCode: 'translation.md',
  SpeechSpec: 'voice-input.md',
  Transcript: 'voice-input.md',
  SpeechCatalog: 'voice-input.md',
  TranscriptionRequest: 'voice-input.md',
  SynthesisProvider: 'read-aloud.md',
  SynthesisRequest: 'read-aloud.md',
  SynthesisSelectionPatch: 'read-aloud.md',
  SynthesisSnapshot: 'read-aloud.md',
  SynthesisSpec: 'read-aloud.md',
  AudioFrame: 'read-aloud.md',
  ReadAloudStatus: 'read-aloud.md',
  ReadingPlan: 'read-aloud.md',
  ReadingTarget: 'read-aloud.md',
  SampleRequest: 'read-aloud.md',
  SegmentRequest: 'read-aloud.md',
  VoiceSelection: 'read-aloud.md',
  CreateTeamTaskRequest: 'agent-team.md',
  TeamId: 'agent-team.md',
  TeamTaskId: 'agent-team.md',
  TeamTaskView: 'agent-team.md',
  TeamProjection: 'agent-team.md',
  UpdateTeamTaskRequest: 'agent-team.md',
  ModDefinition: 'claude-code-mods.md',
  SurfaceSnapshot: 'claude-code-mods.md',
  TokenMeasurement: 'token-meter.md',
  ContextPressureProjection: 'token-meter.md',
  PtcDispatchLog: 'tools.md',
  PostToolDecision: 'tools.md',
  PreToolDecision: 'tools.md',
  ToolDefinition: 'tools.md',
  ToolExecution: 'tools.md',
  ToolHostId: 'tools.md',
  ToolHostTarget: 'tools.md',
  ToolDispatchExecution: 'tools.md',
  ToolExecutionInput: 'tools.md',
  ToolExecutionMode: 'tools.md',
  ToolExecutionResult: 'tools.md',
  ToolExecutionToken: 'tools.md',
  ToolGuard: 'tools.md',
  ToolGuardDenial: 'tools.md',
  ToolRuntime: 'tools.md',
  ToolsService: 'tools.md',
  ToolRegistry: 'tools.md',
  ToolStep: 'tools.md',
  AgentToolRegistry: 'tools.md',
  NativeToolRegistry: 'tools.md',
  ToolCompositionError: 'tools.md',
  ToolRegistryUnavailableError: 'tools.md',
  ToolBatchInput: 'tools.md',
  ToolCallResult: 'tools.md',
  ToolBatchResult: 'tools.md',
  ToolRestriction: 'tools.md',
  ToolSchema: 'tools.md',
  SettingsNamespace: 'settings.md',
  SettingsDescriptor: 'settings.md',
  SettingsDescribeValue: 'settings.md',
  SettingsDocumentOpenValue: 'settings.md',
  AgentPresetDirectoryOpenValue: 'settings.md',
  SettingsNamespaceView: 'settings.md',
  SettingsPathOpView: 'settings.md',
  SettingsSecretView: 'settings.md',
  SettingsPathOp: 'settings.md',
  SettingsDescribeOptions: 'settings.md',
  SkillListRequest: 'skills.md',
  SkillListValue: 'skills.md',
  AuthorizationEntry: 'credentials.md',
  AuthorizationFlow: 'credentials.md',
  AuthorizationInteraction: 'credentials.md',
  AuthorizationMethod: 'credentials.md',
  AuthorizationNotice: 'credentials.md',
  AuthorizationOutcome: 'credentials.md',
  AccountView: 'account.md',
  AccountUpdate: 'account.md',
  AccountDetails: 'account.md',
  AccountClientMetadata: 'account.md',
  AccountNotificationBatch: 'account.md',
  AccountNotificationId: 'account.md',
  AccountNotification: 'account.md',
  AccountNotificationAction: 'account.md',
  AccountNotificationEvent: 'account.md',
  AccountRequestCredential: 'account.md',
  ChatHistoryExportAccess: 'account.md',
  AccountUserId: 'account.md',
  PlatformSession: 'account.md',
  SignInAttemptId: 'account.md',
  DeepSeekApiKeyHeader: 'account.md',
  DeepSeekAuthBilling: 'account.md',
  DeepSeekAuthCandidate: 'account.md',
  DeepSeekAuthConnection: 'account.md',
  DeepSeekAuthDestination: 'account.md',
  DeepSeekAuthKind: 'account.md',
  DeepSeekAuthRequest: 'account.md',
  DeepSeekAuthUnresolved: 'account.md',
  DeepSeekAuthorization: 'account.md',
  AuthorizationPrompt: 'credentials.md',
  AuthorizationRequest: 'credentials.md',
  AuthorizationSession: 'credentials.md',
  AuthorizationSettlement: 'credentials.md',
  AuthorizationStatus: 'credentials.md',
  CredentialRef: 'credentials.md',
  CredentialKey: 'credentials.md',
  CredentialInfo: 'credentials.md',
  CredentialRecord: 'credentials.md',
  CredentialRecordEntry: 'credentials.md',
  CredentialRecordInfo: 'credentials.md',
  ResolvedCredential: 'credentials.md',
  AskUserQuestionAnswer: 'user-questions.md',
  AskUserQuestionRequest: 'user-questions.md',
  TimedUserQuestionResult: 'user-questions.md',
  UserQuestionProvider: 'user-questions.md',
  WebFetchProvider: 'web.md',
  WebFetchRequest: 'web.md',
  WebFetchResult: 'web.md',
  WebProviderInfo: 'web.md',
  WebProviderList: 'web.md',
  WebSearchProvider: 'web.md',
  WebSearchRequest: 'web.md',
  WebSearchResult: 'web.md',
  WorkflowRun: 'workflow.md',
  VerifiedWebhookDelivery: 'webhook.md',
  WebhookRule: 'webhook.md',
  PermissionCatalog: 'permission-presets.md',
  PermissionPresetSetRequest: 'permission-presets.md',
  PermissionSelection: 'permission-presets.md',
  PresetOption: 'permission-presets.md',
  PresetSpec: 'permission-presets.md',
  WebEntryUrl: 'web-server.md',
  WebAdmission: 'web-server.md',
  WebAuthPolicy: 'web-server.md',
  WebAuthRequest: 'web-server.md',
  WebAuthenticationRule: 'web-server.md',
  WebFallback: 'web-server.md',
  PairingRequestId: 'web-server.md',
  PairingDecision: 'web-server.md',
  PairingDecisionResult: 'web-server.md',
  PairingRequestsValue: 'web-server.md',
  WebRoute: 'web-server.md',
  WebResourceRoute: 'web-server.md',
  IndexInjection: 'web-server.md',
  StorageBackend: 'storage.md',
  StorageForms: 'storage.md',
  Domain: 'storage.md',
  DomainSpec: 'storage.md',
  DomainChanged: 'storage.md',
  DomainFacility: 'storage.md',
  Workspace: 'workspace.md',
  ArchiveSessionOptions: 'workspace.md',
  SessionActivity: 'workspace.md',
  SessionActivityRequest: 'workspace.md',
  WorkspaceArchiveSessionRequest: 'workspace.md',
  WorkspaceArchiveValue: 'workspace.md',
  WorkspaceArchiveAllSessionsRequest: 'workspace.md',
  WorkspaceArchiveAllSessionsValue: 'workspace.md',
  WorkspaceCreateRequest: 'workspace.md',
  WorkspaceCreateValue: 'workspace.md',
  WorkspaceDeleteRequest: 'workspace.md',
  WorkspaceDeleteValue: 'workspace.md',
  WorkspaceFollowFrame: 'workspace.md',
  WorkspaceId: 'workspace.md',
  WorkspaceInsertBeforeRequest: 'workspace.md',
  WorkspaceInsertSessionBeforeRequest: 'workspace.md',
  WorkspaceOrderValue: 'workspace.md',
  WorkspacePinSessionRequest: 'workspace.md',
  WorkspacePinValue: 'workspace.md',
  WorkspaceRenameRequest: 'workspace.md',
  WorkspaceUnarchiveSessionRequest: 'workspace.md',
  WorkspaceUnpinSessionRequest: 'workspace.md',
  WorkspaceValue: 'workspace.md',
  ClientArtifactBaseline: 'client-modules.md',
  WebBootGraph: 'client-modules.md',
  SessionTelemetryRecord: 'session-telemetry.md',
  WorkflowRunInfo: 'workflow.md',
  WorkflowStartRequest: 'workflow.md',
  ProjectionDefinition: 'session-projection.md',
  ProjectionHandle: 'session-projection.md',
  SessionProjectionMap: 'session-projection.md',
  ProjectionKeySelection: 'session-projection.md',
  ProjectionChangeListener: 'session-projection.md',
  ProjectionEventChangeListener: 'session-projection.md',
  ProjectionSnapshot: 'session-projection.md',
  CheckpointRows: 'session-projection.md',
  CachedSnapshotOptions: 'session-projection.md',
  DirectoryPickerCapability: 'workspace.md',
  DirectoryListing: 'workspace.md',
  TypertContribution: 'typert.md',
  TypertRemoteEventSource: 'typert.md',
  RemoteEventHostInfo: 'typert.md',
  TypertFace: 'typert.md',
  TypertPackageFilter: 'typert.md',
  TypertPackageRecord: 'typert.md',
  TypertSchemaFilter: 'typert.md',
  TypertSchemaRecord: 'typert.md',
}

/** TypeScript lib and pinned framework types with no repository-owned data page. */
export const FOUNDATION_TYPE_NAMES: ReadonlySet<string> = new Set([
  'Entry', 'Array',
  'Plugin',
  'AbortSignal',
  'Headers',
  'URL',
  'AsyncIterable',
  'Context',
  'Error',
  'EntryTree',
  'Fiber',
  'EntryOptions',
  'Exclude',
  'Extract',
  'Map',
  'NonNullable',
  'NoInfer',
  'Omit',
  'Partial',
  'Pick',
  'Promise',
  'Record',
  'Readonly',
  'ReadonlyMap',
  'ReadonlySet',
  'Request',
  'Response',
  'Buffer',
  'Duplex',
  'IncomingMessage',
  'ServerResponse',
  'ReturnType',
  'Uint8Array',
])

/** Project types deliberately documented outside the subsystems catalog. */
export const TYPE_LINK_EXEMPTIONS: Readonly<Record<string, string>> = {
  RemoteConfigSnapshot: 'packages/boot/remote-config/README.md',
  AnyConnectorAccountView: 'generic connector account view is owned by packages/client/ui-connector-account/README.md',
  ConnectorAccountRegistration: 'Plugins page account registration is owned by packages/client/ui-connector-account/README.md',
  ConnectorAccountsView: 'registered account stream item is owned by packages/client/ui-connector-account/README.md',
  ConnectorOperationId: 'account operation id is owned by packages/client/ui-connector-account/README.md',
  SyncedConfig: 'packages/client/config/README.md',
  CliAccountRegistration: 'vendor CLI and account registration is owned by packages/connector/cli-account/README.md',
  CliAccountHandle: 'registered account handle is owned by packages/connector/cli-account/README.md',
  UpstreamSkillsRegistration: 'entry skill and pinned upstream files registration is owned by packages/connector/upstream-skills/README.md',
  UpstreamSkillsHandle: 'registered upstream files handle is owned by packages/connector/upstream-skills/README.md',
  ActionCardDecision: 'packages/interaction/action-cards/README.md',
  ActionCardId: 'packages/interaction/action-cards/README.md',
  ActionCardKind: 'packages/interaction/action-cards/README.md',
  ActionCardResult: 'packages/interaction/action-cards/README.md',
  ActionCardView: 'packages/interaction/action-cards/README.md',
  ToolExecHost: 'packages/experimental/tool-exec-host/README.md',
  ToolExecHostSelection: 'packages/experimental/tool-exec-host/README.md',
  RecommendationDetails: 'packages/extensions/plugin-recommendations/README.md',
  DeepseekChatImportLimits: 'upload limits returned to the browser are owned by packages/account/deepseek-chat-import/src/types.ts',
  SidechatForkRequest: 'side conversation fork request is owned by packages/experimental/client-ui-sidechat/README.md and src/types.ts',
  SessionAutoResumeView: 'recovery card frames are owned by packages/experimental/session-auto-resume/src/types.ts',
  SessionAutoResumeDecision: 'recovery card decisions are owned by packages/experimental/session-auto-resume/src/types.ts',
  SidechatForkValue: 'side conversation fork value is owned by packages/experimental/client-ui-sidechat/README.md and src/types.ts',
  RewindRequest: 'rewind request is owned by packages/experimental/client-ui-rewind/README.md and src/types.ts',
  RewindResponse: 'rewind response is owned by packages/experimental/client-ui-rewind/README.md and src/types.ts',
  ProductEvent: 'Desktop event fields are owned by packages/client/product-analytics/README.md and src/events.ts',
  ConnectionFetchHandler: 'shared Fetch dispatch is owned by packages/client/connection/src/rpc.ts',
  ConnectionTrustRequest: 'transport authentication input is owned by packages/client/connection/src/rpc.ts',
  PeerAdmission: 'Peer admission outcome is owned by packages/client/connection/src/rpc.ts',
  PeerScope: 'Peer scope contract is owned by packages/typert/protocol/src/types.ts',
  RemoteAccessPolicy: 'access policy contract is owned by packages/api/remote-access/README.md',
  RemoteAccessRequest: 'Gateway decision requests are owned by packages/api/remote-access/README.md',
  RemoteAccessDecision: 'Gateway decisions are owned by packages/api/remote-access/README.md',
  RemoteAccessFrame: 'access snapshot frames are owned by packages/api/remote-access/README.md',
  RemoteAccessBaseline: 'access snapshot frames are owned by packages/api/remote-access/README.md',
  Profile: 'resolved profile layers are owned by packages/boot/app-boot/README.md',
  PatchOptions: 'Include patch entries are owned by vendor/include (vendored upstream)',
  Bot: 'Satori v4 bot contract is owned by vendor/im/core (vendored upstream fork)',
  Capabilities: 'Satori v4 capability view is owned by vendor/im/core (vendored upstream fork)',
  Fragment: 'Satori v4 element fragment is owned by vendor/im/core and vendor/im/element (vendored upstream fork)',
  MembersPage: 'Satori v4 member page is owned by vendor/im/core (vendored upstream fork)',
  MessageStream: 'Satori v4 message stream is owned by vendor/im/core (vendored upstream fork)',
  StreamOptions: 'Satori v4 stream options are owned by vendor/im/core (vendored upstream fork)',
  McpResourceProvider: 'scoped resource provider is owned by packages/mcp/mcp-resources/README.md',
  McpAccountRegistration: 'Plugins page account registration is owned by packages/mcp/mcp-account/README.md',
  CustomServersList: 'custom MCP server list is owned by packages/experimental/client-ui-connectors/README.md',
  ServerDraft: 'custom MCP server form draft is owned by packages/experimental/client-ui-connectors/README.md',
  ImportSource: 'scanned Codex or Claude Code configuration file is owned by packages/experimental/client-ui-connectors/README.md',
  ImportPick: 'previewed server to import is owned by packages/experimental/client-ui-connectors/README.md',
  ImportResult: 'outcome of one imported server is owned by packages/experimental/client-ui-connectors/README.md',
  ExecHostOptionState: 'the New Session execution-host option contract is owned by packages/experimental/client-ui-exec-host/README.md',
  ExecHostOptionListing: 'the execution-host directory listing the option browses is owned by packages/experimental/client-ui-exec-host/README.md',
  ExecHostOptionSelection: 'the recorded execution host and directory are owned by packages/experimental/client-ui-exec-host/README.md',
  'z.ZodType': 'Zod response validation API is owned by https://zod.dev/packages/zod',
  Socket: 'Node.js byte stream API is owned by https://nodejs.org/api/net.html#class-netsocket',
  z: 'schemastery schema constructor is owned by vendor/schemastery (vendored upstream)',
  BeginCommandRequest: 'event-local request contract is owned by packages/client/ui-input-trigger/src/types.ts',
  InsertReferenceRequest: 'event-local request contract is owned by packages/client/ui-input-trigger/src/types.ts',
  ConsumeTokenRequest: 'event-local request contract is owned by packages/client/ui-input-trigger/src/types.ts',
  InsertTextRequest: 'event-local request contract is owned by packages/client/ui-input-trigger/src/types.ts',
  AgentHandle: 'agent ownership handle is owned by packages/core/agent/README.md',
  McpManagedServerStatus: 'managed-server status union is owned by packages/mcp/mcp-manager/README.md',
  McpManagedServerView: 'managed-server list view is owned by packages/mcp/mcp-manager/README.md',
  TimelineInstallation: 'event-local installation record is owned by packages/experimental/timeline/src/delegation.ts',
  McpServerRegistration: 'plugin-registered server entry is owned by packages/mcp/mcp-manager/README.md',
  McpProbeOptions: 'probe options are owned by packages/mcp/mcp-client/README.md',
  McpProbeResult: 'probe outcome union is owned by packages/mcp/mcp-client/README.md',
  Config: 'server configuration union is owned by packages/mcp/mcp-client/README.md',
  ConfigInput: 'server configuration before defaults is owned by packages/mcp/mcp-client/README.md',
  StreamableHttpConfig: 'Streamable HTTP server configuration is owned by packages/mcp/mcp-client/README.md',
  McpOAuthConfig: 'per-server OAuth configuration is owned by packages/mcp/mcp-client/README.md#oauth',
  McpServerInstance: 'server instance mounted by the host is owned by packages/mcp/mcp-client/README.md',
  McpOAuthAuthorization: 'explicit authorization owner is owned by packages/mcp/mcp-client/README.md#oauth',
  McpOAuthAttemptId: 'authorization attempt identity is owned by packages/mcp/mcp-client/README.md#oauth',
  McpOAuthAttemptView: 'authorization progress is owned by packages/mcp/mcp-manager/README.md#oauth-authorization',
  AgentPreset: 'discovered preset record is owned by packages/preset/agent-preset-registry/README.md',
  AgentPresetRoster: 'path-free preset roster is owned by packages/preset/agent-preset-registry/README.md',
  PresetDefinition: 'declarative configuration is owned by packages/preset/agent-preset/README.md',
  Disposable: 'one-shot effect disposer function is owned by vendor/cordis/src/fiber.ts',
  AsyncDisposable: 'TypeScript explicit resource management interface',
  AgentPresetDocument: 'preset composition view is owned by packages/preset/agent-preset-registry/README.md',
  AgentPresetComposition: 'flattened composition rows are owned by packages/preset/agent-preset-registry/README.md',
  AgentPresetInspection: 'retained revision modules and isolation diagnostics are owned by packages/preset/agent-preset-registry/README.md',
  PresetMetadata: 'preset display text is owned by packages/preset/agent-preset-registry/README.md',
  BashEnvContributor: 'service-local extension type is owned by packages/shell/tool-bash/src/index.ts',
  BashEnvVariableInfo: 'service-local metadata type is owned by packages/shell/tool-bash/src/index.ts',
  CompactionAgentContext: 'compaction service input is owned by packages/compaction/compaction/src/index.ts',
  ManualCompactAgentContext: 'manual compaction service input is owned by packages/compaction/compaction/src/index.ts',
  ClientResponse: 'wire response message is owned by packages/client/connection/src/rpc.ts',
  ApprovalRequestId: 'dynamic Plugin approval identity is owned by packages/extensions/cordis-host-runner/src/types.ts',
  CordisErrorDetails: 'Cordis runtime error payload is owned by packages/extensions/cordis-host-runner/src/types.ts',
  CordisInspectPlatform: 'Cordis inspect platform identity is owned by packages/extensions/cordis-host-runner/src/types.ts',
  CordisInspectProviderManifest: 'Cordis inspect provider manifest is owned by packages/extensions/cordis-host-runner/src/types.ts',
  CordisInspectProviderView: 'Cordis inspect provider view is owned by packages/extensions/cordis-host-runner/src/types.ts',
  CordisInspectQueryRequest: 'Cordis inspect transport payload is owned by packages/extensions/cordis-host-runner/src/types.ts',
  CordisInspectQueryResolution: 'Cordis inspect query result is owned by packages/extensions/cordis-host-runner/src/types.ts',
  CordisInspectQueryResolved: 'Cordis inspect transport payload is owned by packages/extensions/cordis-host-runner/src/types.ts',
  CordisInspectRequestId: 'Cordis inspect request identity is owned by packages/extensions/cordis-host-runner/src/types.ts',
  CordisInspectResolveAck: 'Cordis inspect resolution acknowledgement is owned by packages/extensions/cordis-host-runner/src/types.ts',
  CordisDynamicPackageId: 'dynamic Package identity is owned by packages/extensions/cordis-host-runner/src/types.ts',
  CordisDynamicPluginId: 'dynamic Plugin identity is owned by packages/extensions/cordis-host-runner/src/types.ts',
  CordisDynamicPluginRunId: 'dynamic Plugin run identity is owned by packages/extensions/cordis-host-runner/src/types.ts',
  CordisDynamicRunMode: 'dynamic Plugin activation mode is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisClientSource: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisDefineReceipt: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisDefineRequest: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisHostHalfResult: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisInventoryRow: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisInvokeResult: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisPackageInspection: 'dynamic Package source inspection is owned by packages/extensions/cordis-host-runner/src/registry.ts',
  DynamicCordisPluginInspection: 'dynamic Plugin inspection is owned by packages/extensions/cordis-host-runner/src/registry.ts',
  DynamicCordisRequestResolved: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisRetracted: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisRunRequest: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisPackage: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisReference: 'dynamic Plugin reference is owned by packages/extensions/cordis-host-runner/src/registry.ts',
  DynamicCordisRenderFailure: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisResolveAck: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisRunResolution: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisRunResponse: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisSnapshotRow: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisStopResponse: 'dynamic Plugin stop result is owned by packages/extensions/cordis-host-runner/src/types.ts',
  DynamicCordisUndefineReceipt: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  HostCordisInspectProviderRegistration: 'Host inspect provider registration is owned by packages/extensions/cordis-host-runner/src/inspect-registry.ts',
  DomainImpl: 'domain implementation contract is owned by packages/storage/storage-domain/README.md',
  CommandExecution: 'executor return contract is owned by packages/interaction/commands/src/index.ts',
  'z.core.JSONSchema.BaseSchema': 'zod projection output is owned by the zod v4 API',
  'z.core.ToJSONSchemaParams': 'zod projection parameters are owned by the zod v4 API',
  RuntimeInfo: 'Kit runtime metadata is owned by the @deepseek-ai/libreoffice-kit API',
  EditorDocument: 'interactive native editor handle is owned by the @deepseek-ai/libreoffice-kit/editor API',
  TypertDisposer: 'Typert lifecycle contract is owned by packages/typert/protocol/README.md',
  InvokeRemoteRequest: 'gateway invocation contract is owned by packages/api/gateway/README.md',
  LocaleDict: 'service-local dictionary fields are owned by packages/client/i18n/src/index.ts',
  ThemeTokens: 'service-local token dictionary is owned by packages/client/ui-theme/src/index.ts',
  Translate: 'service-local bound translator is owned by packages/client/i18n/src/index.ts',
  WebUpgradeRoute:
    'upgrade route registration contract is owned by packages/host/webserver/src/index.ts',
  JsonValue: 'JSON value union is owned by packages/core/session/src/json.ts',
  KnobState: 'projection unit state fields are owned by packages/interaction/permission-presets/README.md',
  PromptAssembly: 'assembly result is owned by packages/core/system-prompt/README.md',
  PromptPresentation: 'presentation inputs are owned by packages/core/system-prompt/README.md',
  RequestRunId: 'dynamic-package payload contract is owned by packages/extensions/cordis-host-runner/src/types.ts',
  RpcReceipt: 'carrier-layer receipt is owned by packages/client/connection/src/rpc.ts',
  SubagentRunEndInfo: 'event payload contract is owned by packages/subagent/subagent/src/types.ts',
  SubagentRunInfo: 'event payload contract is owned by packages/subagent/subagent/src/types.ts',
  WorkflowAgentEndInfo: 'event-local snapshot is owned by packages/workflow/workflow/src/index.ts',
  WorkflowAgentInfo: 'event-local snapshot is owned by packages/workflow/workflow/src/index.ts',
  WorkflowResultInfo: 'event-local snapshot is owned by packages/workflow/workflow/src/index.ts',
  WorkspaceFileScope: 'Host workspace file lookup contract is owned by packages/api/workspace-files/README.md',
  WorkspaceByteReadOptions: 'Host workspace file endpoint contract is owned by packages/api/workspace-files/README.md',
  WorkspaceByteRange: 'Host workspace file endpoint contract is owned by packages/api/workspace-files/README.md',
  WorkspaceDirectoryListing: 'Host workspace file endpoint contract is owned by packages/api/workspace-files/README.md',
  WorkspaceFileBytes: 'Host workspace file endpoint contract is owned by packages/api/workspace-files/README.md',
  WorkspaceFileChange: 'Host workspace file endpoint contract is owned by packages/api/workspace-files/README.md',
  WorkspaceFileWatchFrame: 'Host workspace file endpoint contract is owned by packages/api/workspace-files/README.md',
  WorkspaceFileRange: 'Host workspace file endpoint contract is owned by packages/api/workspace-files/README.md',
  WorkspaceFileStat: 'Host workspace file endpoint contract is owned by packages/api/workspace-files/README.md',
  WorkspaceFileText: 'Host workspace file endpoint contract is owned by packages/api/workspace-files/README.md',
  WorkspaceFileSearchRequest: 'Host workspace file endpoint contract is owned by packages/api/workspace-files/README.md',
  WorkspaceFileSearchResult: 'Host workspace file endpoint contract is owned by packages/api/workspace-files/README.md',
  TerminalShell: 'Browser terminal shell profiles are owned by packages/api/terminal-controller/README.md',
  TerminalEnvironment: 'Browser terminal environment fields are owned by packages/api/terminal-controller/README.md',
  WebTerminalInfo: 'Browser terminal metadata is owned by packages/api/terminal-controller/README.md',
  TerminalCreateRequest: 'Browser terminal allocation fields are owned by packages/api/terminal-controller/README.md',
  TerminalInput: 'Browser terminal input commands are owned by packages/api/terminal-controller/README.md',
  TerminalFrame: 'Browser terminal stream frames are owned by packages/api/terminal-controller/README.md',
  TerminalRetentionFrame: 'Browser terminal window holds are owned by packages/api/terminal-controller/README.md',
  WebTerminalId: 'Browser terminal identity is owned by packages/api/terminal-controller/README.md',
  AgentTerminal: 'Agent terminal handles are owned by packages/api/terminal-controller/README.md',
  AgentTerminalRequest: 'Agent terminal allocation fields are owned by packages/api/terminal-controller/README.md',
  TerminalScreenRequest: 'Browser terminal screen reads are owned by packages/api/terminal-controller/README.md',
  TerminalScreenPage: 'Browser terminal screen reads are owned by packages/api/terminal-controller/README.md',
  TerminalHandBackOutcome: 'Agent terminal hand-back outcomes are owned by packages/api/terminal-controller/README.md',
}

/** Repository data policy consumed by the Cordis catalog projector. */
export const CORDIS_CATALOG_POLICY: CordisCatalogPolicy = {
  linkedTypePages: LINK_MAP,
  foundationTypeNames: FOUNDATION_TYPE_NAMES,
  typeLinkExemptions: TYPE_LINK_EXEMPTIONS,
  runtimeServiceExclusions: new Set(['cordisInspect', 'dynamicCordisRunner']),
  runtimeServices: [{
    key: 'timer',
    type: 'TimerService',
    abstract: false,
    doc: 'Disposable timer helpers mixed into Cordis contexts.',
    source: 'vendor/timer/src/index.ts:12',
    methods: [
      {
        signature: 'timeout(callback: () => void, delay: number): () => void',
        jsDoc: '/** Run a callback once and return its disposer. */',
      },
      {
        signature: 'timeout(delay: number): Promise<void>',
        jsDoc: '/** Resolve after a delay; disposal rejects the pending promise. */',
      },
      {
        signature: 'interval(callback: () => void, delay: number): () => void',
        jsDoc: '/** Run a callback repeatedly and return its disposer. */',
      },
      {
        signature: 'interval<R = any>(delay: number): AsyncIterableIterator<void, R, void>',
        jsDoc: '/** Return an async iterator of timer ticks. */',
      },
      {
        signature: 'throttle<F extends (...args: any[]) => any>(callback: F, delay: number, noTrailing?: boolean): ((...args: Parameters<F>) => void) & { dispose: () => void }',
        jsDoc: '/** Return a throttled function whose timer is disposed with the current fiber. */',
      },
      {
        signature: 'debounce<F extends (...args: any[]) => any>(callback: F, delay: number): ((...args: Parameters<F>) => void) & { dispose: () => void }',
        jsDoc: '/** Return a debounced function whose timer is disposed with the current fiber. */',
      },
    ],
  }],
  inheritedEvents: [
    { name: 'internal/plugin', summary: 'A plugin fiber was created.', source: 'vendor/cordis/src/events.ts:337' },
    { name: 'internal/status', summary: 'A fiber changed lifecycle state.', source: 'vendor/cordis/src/events.ts:339' },
    { name: 'internal/service', summary: 'A service binding was refreshed in the matching isolation scope.', source: 'vendor/cordis/src/events.ts:341' },
    { name: 'internal/update', summary: 'Waterfall: apply resolved config; omitting next() keeps the current instance.', source: 'vendor/cordis/src/events.ts:348' },
    { name: 'internal/commit', summary: 'Persist raw config from a programmatic update unless noSave is set.', source: 'vendor/cordis/src/events.ts:355' },
    { name: 'internal/config', summary: 'Waterfall: resolve a candidate after injections are active without publishing it.', source: 'vendor/cordis/src/events.ts:362' },
    { name: 'internal/get', summary: 'Waterfall: a service is being read from the store.', source: 'vendor/cordis/src/events.ts:364' },
    { name: 'internal/set', summary: 'Waterfall: a service is being written to the store.', source: 'vendor/cordis/src/events.ts:366' },
    { name: 'internal/listener', summary: 'A listener was registered.', source: 'vendor/cordis/src/events.ts:368' },
    { name: 'internal/dispatch', summary: 'An event is being dispatched to listeners.', source: 'vendor/cordis/src/events.ts:370' },
    { name: 'exit', summary: 'The process is exiting on a signal.', source: 'vendor/loader/src/index.ts:25' },
    { name: 'loader/config-update', summary: 'The loader config tree changed.', source: 'vendor/loader/src/index.ts:26' },
    { name: 'loader/entry-init', summary: 'A config entry is being initialized.', source: 'vendor/loader/src/index.ts:27' },
    { name: 'loader/partial-dispose', summary: 'An entry is being partially disposed on reload.', source: 'vendor/loader/src/index.ts:28' },
    { name: 'loader/patch-context', summary: 'A context is being patched during a reload.', source: 'vendor/loader/src/index.ts:41' },
    { name: 'loader/volatile-update', summary: 'Volatile config values committed into the running fiber without a remount; dispatched to the owning fiber only.', source: 'vendor/loader/src/index.ts:34' },
  ],
  inheritedServices: [
    { name: 'ctx.on / ctx.once', summary: 'Register an event listener (disposable).', source: 'vendor/cordis/src/events.ts:34' },
    { name: 'ctx.emit / ctx.parallel / ctx.serial / ctx.bail / ctx.waterfall', summary: 'Dispatch an event (sync / awaited / first-bail / short-circuit chain).', source: 'vendor/cordis/src/events.ts:34' },
    { name: 'ctx.plugin / ctx.inject', summary: 'Load a plugin / declare required services.', source: 'vendor/cordis/src/registry.ts:164' },
    { name: 'ctx.effect', summary: 'Register a disposable side effect tied to the fiber.', source: 'vendor/cordis/src/fiber.ts:9' },
    { name: 'ctx.get / ctx.set / ctx.provide / ctx.accessor / ctx.mixin', summary: 'Low-level service-store access and binding.', source: 'vendor/cordis/src/reflect.ts:7' },
    { name: 'ctx.extend / ctx.isolate / ctx.intercept', summary: 'Derive a child context (scoped services / isolation / interception).', source: 'vendor/cordis/src/context.ts:42' },
    { name: 'ctx[Context.root] / ctx.fiber / ctx.registry / ctx.reflect / ctx.events / ctx.logger', summary: 'Ambient handles onto the running context graph.', source: 'vendor/cordis/src/context.ts:16' },
    { name: 'ctx.timer (+ interval / timeout / throttle / debounce)', summary: 'Disposable timer helpers. The `timer` key is provided at runtime; the four supported helpers are mixed onto ctx directly (declared via Pick).', source: 'vendor/timer/src/index.ts:4' },
    { name: 'ctx.loader', summary: 'The config Loader that booted the app (present under the loader).', source: 'vendor/loader/src/index.ts:30' },
  ],
}


/**
 * Splice a page's generated Cordis API region into its Markdown content.
 * The page must contain exactly one `cordis-surface` marker region (the markers are
 * part of the hand-owned page skeleton once, then owned by the generator);
 * zero or several is a partition error the caller reports with the page path.
 * The match is on THIS generator's exact markers, not the generic region
 * grammar, so a page carrying only some other generator's region fails loud
 * instead of having that region overwritten.
 * @param content - the page's current full Markdown text.
 * @param region - the freshly rendered marker-delimited region.
 * @returns the page text with the region replaced.
 */
export function spliceRegion(content: string, region: string): string {
  const lines = content.split('\n')
  const begins = lines.flatMap((line, index) => (line === REGION_BEGIN ? [index] : []))
  const ends = lines.flatMap((line, index) => (line === REGION_END ? [index] : []))
  if (begins.length !== 1 || ends.length !== 1) {
    throw new Error(`expected exactly 1 cordis-surface region, found ${begins.length} BEGIN/${ends.length} END; add the BEGIN/END cordis-surface markers once`)
  }
  const begin = begins[0] ?? -1
  const end = ends[0] ?? -1
  if (end < begin) throw new Error('cordis-surface END marker precedes its BEGIN')
  return [...lines.slice(0, begin), ...region.split('\n'), ...lines.slice(end + 1)].join('\n')
}

/** The declared-vs-rendered inputs {@link walkPartitionProblems} judges. */
export interface WalkPartitionInput {
  /** Service key → source pointer, as the rendering projection produced them. */
  readonly renderedKeys: ReadonlyMap<string, string>
  /** Event scopes the rendering projection produced. */
  readonly renderedScopes: ReadonlySet<string>
  /** Event names the rendering projection produced. */
  readonly renderedEventNames: ReadonlySet<string>
  /** Context key → first declaring file, from the independent AST scan. */
  readonly declaredKeys: ReadonlyMap<string, string>
  /** Event name → first declaring file, from the independent AST scan. */
  readonly declaredEvents: ReadonlyMap<string, string>
}

/** The curated partition maps {@link walkPartitionProblems} enforces. */
export interface WalkPartitionMaps {
  readonly servicePage: Readonly<Record<string, string>>
  readonly serviceWalkExemptions: Readonly<Record<string, string>>
  readonly eventScopePage: Readonly<Record<string, string>>
  readonly eventWalkExemptions: Readonly<Record<string, string>>
}

/** Project paired Markdown destinations in one generated region to the page's locale. */
export function localizePageRegion(region: string, pageRel: string, scanRoot: string = root): string {
  if (!pageRel.endsWith('.zh.md')) return region
  const manifest = parseTranslationPairingManifest(
    readFileSync(resolve(scanRoot, 'scripts/translation-pairing.manifest.json'), 'utf8'),
  )
  return rewriteTranslationLinkLocales(region, {
    repoRoot: scanRoot,
    sourcePath: pageRel,
    isTranslationPairSource: translationPairSourcePredicate(manifest),
  }).content
}

/**
 * Judge the rendered API and the independent AST scan against the curated
 * partition maps, fail-closed in both directions for services AND events: a
 * rendered key/scope must be mapped to a page, a mapped key/scope must still
 * render, and — the backstop — a DECLARED key/event the projection cannot see
 * must carry a named walk exemption (a rendered one must not). A third
 * direction guards the scan itself: everything rendered must also be declared
 * to the scan, so a scan blind spot cannot decay silently. Pure so the
 * acceptance paths are provable without running the projection.
 * @param input - rendered API plus the declared-key/event scans.
 * @param maps - the curated page maps and walk exemptions.
 * @returns one message per violation, empty when the partition holds.
 */
export function walkPartitionProblems(input: WalkPartitionInput, maps: WalkPartitionMaps): string[] {
  const problems: string[] = []
  for (const [key, source] of input.renderedKeys) {
    if (!Object.hasOwn(maps.servicePage, key)) problems.push(`service ctx.${key} (${source}) has no SERVICE_PAGE entry; every service maps to exactly one subsystems page.`)
  }
  for (const scope of [...input.renderedScopes].sort()) {
    if (!Object.hasOwn(maps.eventScopePage, scope)) problems.push(`event scope '${scope}/*' has no EVENT_SCOPE_PAGE entry; every event scope maps to exactly one subsystems page.`)
  }
  for (const key of Object.keys(maps.servicePage)) {
    if (!input.renderedKeys.has(key)) problems.push(`SERVICE_PAGE maps 'ctx.${key}' but the projection discovers no such service; remove the stale entry.`)
  }
  for (const scope of Object.keys(maps.eventScopePage)) {
    if (!input.renderedScopes.has(scope)) problems.push(`EVENT_SCOPE_PAGE maps '${scope}/*' but the projection discovers no such scope; remove the stale entry.`)
  }
  // The rendering projection only sees a Context key it can resolve to a
  // documented service class. The independent scan reads EVERY Context merge
  // so a key the projection cannot render must either be rendered (mapped) or
  // carry a named SERVICE_WALK_EXEMPTIONS reason — never vanish silently.
  for (const [key, rel] of input.declaredKeys) {
    const rendered = input.renderedKeys.has(key)
    const exempt = Object.hasOwn(maps.serviceWalkExemptions, key)
    if (!rendered && !exempt) {
      problems.push(`ctx.${key} (${rel}) is declared in a Context merge but invisible to the rendering projection; map it in SERVICE_PAGE (after making it renderable) or name it in SERVICE_WALK_EXEMPTIONS with its documentation owner.`)
    }
    if (rendered && exempt) problems.push(`ctx.${key} is rendered by the projection but still listed in SERVICE_WALK_EXEMPTIONS; remove the stale exemption.`)
  }
  for (const key of Object.keys(maps.serviceWalkExemptions)) {
    if (!input.declaredKeys.has(key)) problems.push(`SERVICE_WALK_EXEMPTIONS names 'ctx.${key}' but no Context merge declares it; remove the stale exemption.`)
  }
  // The event mirror of the service backstop: the projection walks only files
  // reachable from host-face package exports, so a client-face or unreachable
  // Events merge would otherwise vanish without a trace.
  for (const [name, rel] of input.declaredEvents) {
    const rendered = input.renderedEventNames.has(name)
    const exempt = Object.hasOwn(maps.eventWalkExemptions, name)
    if (!rendered && !exempt) {
      problems.push(`event '${name}' (${rel}) is declared in an Events merge but invisible to the rendering projection; make it renderable (mapped via EVENT_SCOPE_PAGE) or name it in EVENT_WALK_EXEMPTIONS with its documentation owner.`)
    }
    if (rendered && exempt) problems.push(`event '${name}' is rendered by the projection but still listed in EVENT_WALK_EXEMPTIONS; remove the stale exemption.`)
  }
  for (const name of Object.keys(maps.eventWalkExemptions)) {
    if (!input.declaredEvents.has(name)) problems.push(`EVENT_WALK_EXEMPTIONS names '${name}' but no Events merge declares it; remove the stale exemption.`)
  }
  // Self-check the scan itself: everything the projection renders is declared
  // in a Context/Events merge the scan must also reach, so a rendered key or
  // event the scan cannot see means the SCAN regressed (glob, prefilter, or
  // block walk) — a partial blind spot that exemption staleness alone would
  // never appear.
  for (const key of input.renderedKeys.keys()) {
    if (!input.declaredKeys.has(key)) problems.push(`ctx.${key} is rendered by the projection but the independent scan finds no Context merge declaring it; the scan has a blind spot (glob, prefilter, or module-block walk) — fix the scan, not the maps.`)
  }
  for (const name of input.renderedEventNames) {
    if (!input.declaredEvents.has(name)) problems.push(`event '${name}' is rendered by the projection but the independent scan finds no Events merge declaring it; the scan has a blind spot (glob, prefilter, or module-block walk) — fix the scan, not the maps.`)
  }
  return problems
}

/**
 * Compute every generated artifact: the inherited-tier page, the model-facing
 * runtime API module, plus, per mapped subsystems page, the pair's two updated
 * documents with the injected region. Fail-loud partition checks live here: an
 * unmapped service/event scope, a mapping whose page file does not exist, a
 * curated entry whose key/scope the projection no longer discovers, a declared
 * Context key or Events member the projection cannot see without a named walk
 * exemption, and a mapped page missing its markers are all aggregated errors.
 * @param runtimeOnly - omit documentation artifacts when regenerating the Host lookup modules.
 * @returns `[repo-relative path, exact content]` for the selected artifacts.
 */
export function computeOutputs(runtimeOnly = false): [string, string][] {
  const { projector, model } = projectCordisCatalog(root, CORDIS_CATALOG_POLICY)
  const { catalog, types } = projector.renderSplitRuntimeApi(model, {
    catalog: './api-catalog.ts',
    types: './api-catalog-types.ts',
  })
  const runtimeOutputs: [string, string][] = [
    [OUT_RUNTIME_API, catalog],
    [OUT_RUNTIME_TYPES, types],
  ]
  for (const [file, content] of runtimeOutputs) {
    const bytes = Buffer.byteLength(content)
    if (bytes > HOST_RUNTIME_FILE_MAX_BYTES) {
      throw new Error(
        `gen-cordis-catalog: ${file} requires ${bytes} bytes, above the repository limit of ${HOST_RUNTIME_FILE_MAX_BYTES}. Split its generated data into smaller modules.`,
      )
    }
  }
  if (runtimeOnly) return runtimeOutputs

  const services = [...model.services]
  const events = [...model.events]

  const declaredKeys = new Map<string, string>()
  const declaredEvents = new Map<string, string>()
  for (const { rel, sf, body } of contextMergeFiles(root, ['packages/*/*/src/**/*.ts', 'packages/*/*/src/**/*.tsx'])) {
    for (const key of contextKeyMap(body, sf).keys()) {
      if (!declaredKeys.has(key)) declaredKeys.set(key, rel)
    }
    for (const name of eventNameList(body, sf)) {
      if (!declaredEvents.has(name)) declaredEvents.set(name, rel)
    }
  }
  const problems = walkPartitionProblems({
    renderedKeys: new Map(services.map(s => [s.key, s.source])),
    renderedScopes: new Set(events.map(e => e.scope)),
    renderedEventNames: new Set(events.map(e => e.name)),
    declaredKeys,
    declaredEvents,
  }, {
    servicePage: SERVICE_PAGE,
    serviceWalkExemptions: SERVICE_WALK_EXEMPTIONS,
    eventScopePage: EVENT_SCOPE_PAGE,
    eventWalkExemptions: EVENT_WALK_EXEMPTIONS,
  })
  if (problems.length > 0) throw new Error(`gen-cordis-catalog: ${problems.length} partition violation(s):\n${problems.map(p => `  ${p}`).join('\n')}`)

  const pages = [...new Set([...Object.values(SERVICE_PAGE), ...Object.values(EVENT_SCOPE_PAGE)])].sort()
  const outputs: [string, string][] = [
    [OUT_INHERITED, renderInheritedPage(CORDIS_CATALOG_POLICY)],
    ...runtimeOutputs,
  ]
  for (const page of pages) {
    const region = renderPageRegion(
      page,
      services.filter(s => SERVICE_PAGE[s.key] === page),
      events.filter(e => EVENT_SCOPE_PAGE[e.scope] === page),
      CORDIS_CATALOG_POLICY,
    )
    for (const side of [page, page.replace(/\.md$/, '.zh.md')]) {
      const rel = `${SUBSYSTEMS_DIR}/${side}`
      const localizedRegion = localizePageRegion(region, rel)
      let current: string
      try {
        current = readFileSync(resolve(root, rel), 'utf8')
      } catch {
        // Both pair sides must exist before a region can be injected; the
        // pairing gate owns pair completeness, this generator names the miss.
        problems.push(`${rel}: mapped subsystems page does not exist.`)
        continue
      }
      try {
        outputs.push([rel, spliceRegion(current, localizedRegion)])
      } catch (error) {
        problems.push(`${rel}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  if (problems.length > 0) throw new Error(`gen-cordis-catalog: ${problems.length} page violation(s):\n${problems.map(p => `  ${p}`).join('\n')}`)
  return outputs
}

/** CLI entry. `--runtime-only` selects the Host catalog and `--check` reports stale outputs.
 * @returns nothing; writes files or reports freshness through the process.
 */
export function main(): void {
  const runtimeOnly = process.argv.includes('--runtime-only')
  const outputs = computeOutputs(runtimeOnly)
  if (!runtimeOnly) outputs.push(...renderCordisCoreApiPages())
  if (process.argv.includes('--check')) {
    const stale: string[] = []
    for (const [out, content] of outputs) {
      let committed: string | null = null
      try {
        committed = readFileSync(resolve(root, out), 'utf8')
      } catch {
        // Only ENOENT (not yet generated) is expected; a present-but-unreadable
        // file is not a state this repo produces. Either way the remedy is the
        // same — regenerate — so treat a read failure as "stale".
        committed = null
      }
      if (committed !== content) stale.push(out)
    }
    if (stale.length === 0) {
      console.log(`gen-cordis-catalog: ${outputs.length} generated file(s)/region(s) are up to date.`)
      process.exit(0)
    }
    console.error(`gen-cordis-catalog: stale — ${stale.join(', ')}. Run \`pnpm run gen-cordis-catalog\` and commit the result.`)
    process.exit(1)
  }

  let changedPages = 0
  for (const [out, content] of outputs) {
    const destination = resolve(root, out)
    if (existsSync(destination) && readFileSync(destination, 'utf8') === content) continue
    mkdirSync(dirname(destination), { recursive: true })
    writeFileSync(destination, content)
    changedPages++
  }
  console.log(`gen-cordis-catalog: ${outputs.length} artifact(s) computed, ${changedPages} written.`)
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  main()
}
