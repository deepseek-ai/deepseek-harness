/**
 * The workspace domain declaration: record schemas and the `defineDomain` spec
 * the registry opens. The zod schemas validate the stored format at the
 * durability boundary and are the direct source of a future RPC wire projection.
 * @module @deepseek-ai/dsh-workspace/src/spec
 */

import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { EnvironmentId, WorkspaceId } from './types.ts'

/** Workspace id schema at the durable boundary; branding has no runtime representation. */
const workspaceId = z.string().transform(value => value as WorkspaceId)

/** Environment id schema at the durable boundary; branding has no runtime representation. */
const environmentId = z.string().transform(value => value as EnvironmentId)

const sessionId = z.string().transform(value => brandString<SessionId>(value))

/**
 * Stored form of one resource of an environment. `kind` names what the
 * resource is; a record that lacks it or names another kind is invalid.
 */
const environmentResource = z.object({ kind: z.literal('dir'), path: z.string() })

/**
 * Stored form of one environment. `resources` holds at least one physical
 * absolute directory and its first entry is the main directory; timestamps
 * are ISO-8601 strings.
 */
export const environmentRecord = z.object({
  resources: z.tuple([environmentResource], environmentResource),
  createdAt: z.string(),
  updatedAt: z.string(),
})

/** One stored environment record, inferred from {@link environmentRecord}. */
export type EnvironmentRecord = z.infer<typeof environmentRecord>

/**
 * Stored form of one workspace record. `defaultEnvironmentId` names the record of
 * the `environments` table that this workspace owns; `sessionIds` is the
 * ordered ownership account (array order is display order); timestamps are
 * ISO-8601 strings.
 */
export const workspaceRecord = z.object({
  title: z.string(),
  defaultEnvironmentId: environmentId,
  sessionIds: z.array(sessionId),
  createdAt: z.string(),
  updatedAt: z.string(),
})

/** One stored workspace record, inferred from {@link workspaceRecord}. */
export type WorkspaceRecord = z.infer<typeof workspaceRecord>

/**
 * Workspace record of domain version 2, which owned one directory: `path` is
 * the `fs.realpath` canon stamped at create. The registry rewrites each such
 * record at startup; no other reader meets one.
 */
export const directoryWorkspaceRecord = z.object({
  path: z.string(),
  title: z.string(),
  sessionIds: z.array(sessionId),
  createdAt: z.string(),
  updatedAt: z.string(),
})

/** One version 2 workspace record, inferred from {@link directoryWorkspaceRecord}. */
export type DirectoryWorkspaceRecord = z.infer<typeof directoryWorkspaceRecord>

/**
 * What the `workspaces` table can hold on the medium: a current record, or a
 * version 2 record until the registry's startup rewrite replaces it. The
 * current form is tried first, and a version 2 record fails it for want of
 * `defaultEnvironmentId`.
 */
const storedWorkspaceRecord = z.union([workspaceRecord, directoryWorkspaceRecord])

/** One record as the `workspaces` table stores it, inferred from the stored union. */
export type StoredWorkspaceRecord = z.infer<typeof storedWorkspaceRecord>

/**
 * Recoverable two-write mutation marker. The marker is persisted before the
 * record/order pair can diverge, so startup can distinguish an interrupted
 * registry operation from unexplained medium corruption.
 */
const workspacePendingMutation = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('create'), workspaceId }),
  z.object({ operation: z.literal('delete'), workspaceId }),
])

/**
 * Durable registry state. `initialized` distinguishes a valid empty registry
 * from one that still needs the header-only history bootstrap;
 * `workspaceIds` is the authoritative display order. `archivedSessionIds` is
 * the registry-global archive set layered over workspace accounting: an
 * archived session keeps its `sessionIds` slot (unarchiving must restore the
 * position), so the set never participates in the one-owner accounting
 * invariant. `pinnedSessionIds` is the registry-global pin set in pin order
 * (most recently pinned first); pinning and archival are mutually
 * exclusive, so archiving drops the session's pin. Both session sets are
 * defaulted so records written before the fields parse unchanged.
 */
export const workspaceDomainState = z.object({
  initialized: z.boolean(),
  /** First-use Workspace identity, retained after its registration is deleted. */
  defaultWorkspaceId: workspaceId.optional(),
  workspaceIds: z.array(workspaceId),
  archivedSessionIds: z.array(sessionId).default([]),
  pinnedSessionIds: z.array(sessionId).default([]),
  pendingMutation: workspacePendingMutation.optional(),
})

/** Durable registry state inferred from {@link workspaceDomainState}. */
export type WorkspaceDomainState = z.infer<typeof workspaceDomainState>

/**
 * The workspace domain spec: the `workspaces` table keyed by
 * {@link WorkspaceId}, the `environments` table keyed by {@link EnvironmentId},
 * and the bootstrap/order singleton. Version 3 gives a workspace a default
 * environment in place of its directory; a version 2 unit opens too, and the
 * registry rewrites its records before it serves any. The registry opens this
 * through `ctx.storage.domain`; the spec object is the single source of the
 * domain's identity, version, and schemas.
 */
export const workspaceDomainSpec = defineDomain({
  name: 'workspace',
  version: 3,
  compatibleVersions: [2],
  global: {
    schema: workspaceDomainState,
    initial: { initialized: false, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] },
  },
  tables: {
    workspaces: domainTable<WorkspaceId, StoredWorkspaceRecord>(storedWorkspaceRecord),
    environments: domainTable<EnvironmentId, EnvironmentRecord>(environmentRecord),
  },
})
