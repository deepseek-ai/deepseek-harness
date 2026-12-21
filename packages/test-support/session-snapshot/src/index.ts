/**
 * Exposes the ACP launcher, scripted scenarios, normalizers and snapshot suite factory. Import only inside
 * Vitest because the suite module loads the test runner.
 * @see [Writing a snapshot suite](../README.md#writing-a-snapshot-suite)
 * @module @deepseek-ai/dsh-session-snapshot
 */

export {
  redactSessionSnapshotIds,
} from './identity.ts'
export {
  REPLAY_CREDENTIAL_ENV,
  runScenario,
  snapshotSpillRoot,
  type HarvestedLog,
  type InputScript,
  type InputStep,
  type PermissionAnswer,
  type RunOptions,
  type RunResult,
} from './harness.ts'
export {
  launchAcpTestAgent,
  materializeProfilePatch,
  type AcpTestLaunchOptions,
  type AgentUnderTest,
  type LaunchedAcpTestAgent,
} from './launcher.ts'
export {
  extractSnapshotSpillPaths,
  normalizeSessionFormatMetadata,
  normalizeSessionLog,
  normalizeSessionSnapshot,
  normalizeSessionSnapshots,
  normalizeStdout,
  scrubModelRequestBulk,
  scrubSessionSnapshot,
  scrubSystemPrompts,
  scrubToolSchemas,
  tokenizeSessionFixtureCwd,
  type CwdPathMode,
  type NormalizeContext,
  type NormalizeOptions,
} from './normalize.ts'
export {
  parseSnapshotManifest,
  writesCurrentSessionFixtures,
  type SnapshotHeaderManifest,
  type SnapshotInputAttachment,
  type SnapshotInputManifest,
  type SnapshotManifest,
  type SnapshotPermission,
  type SnapshotPlatform,
  type SnapshotProfile,
  type SnapshotRecording,
  type SnapshotReplayManifest,
  type SnapshotSessionReference,
  type SnapshotSessionFormatCoverage,
  type SnapshotSessionFormatManifest,
  type SnapshotSessionWriteMode,
  type SnapshotWorkspaceManifest,
} from './manifest.ts'
export {
  assertPersistedSessionVersion,
  assertSessionFixtureVersion,
  latestPersistedSessionPaths,
  parsePersistedSessionFilename,
  parseSessionFixtureName,
  persistedSessionFilename,
  sessionFixtureFiles,
  sessionFixtureName,
  sessionFixtureNames,
  sessionHeaderVersion,
  writerSnapshotName,
  type PersistedSessionFile,
  type SessionFixtureFile,
} from './session-files.ts'
export {
  assertUniqueSnapshotContents,
  formatSystemPromptSnapshot,
  formatToolSchemasSnapshot,
  fixtureContext,
  headerChangeCount,
  defineAcpSnapshotSuite,
  normalizedHeaders,
  normalizedSystemPrompts,
  normalizedToolSchemas,
  parseSystemPromptSnapshot,
  parseToolSchemasSnapshot,
  refreshFixtureReplacements,
  reconcileCatalogCreationTimes,
  restorePinnedToolSchemas,
  stabilizeFixtureMessageIds,
  stabilizeRefreshLog,
  systemPromptPrecedesRequests,
  type NamedSnapshotContent,
  type Scenario,
  type SnapshotSuiteOptions,
} from './suite.ts'
export {
  captureExpectedWorkspaceSnapshot,
  captureWorkspaceSnapshot,
  EMPTY_WORKSPACE_MARKER,
  type CaptureWorkspaceSnapshotOptions,
  type WorkspaceBinaryFileSnapshot,
  type WorkspaceEmptyDirectorySnapshot,
  type WorkspaceSnapshotEntry,
  type WorkspaceSymlinkSnapshot,
  type WorkspaceTextFileSnapshot,
} from './workspace.ts'
