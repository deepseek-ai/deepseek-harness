/**
 * The import controller scans other tools' configuration files when the dialog opens, imports the picked servers as
 * one call, closes the dialog when the Host imported every pick, and scans again when it skipped every pick.
 */
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { CustomServersState } from '../src/client/custom-servers-store.ts'
import { ImportServersController } from '../src/client/import-store.ts'
import type { ImportPick, ImportResult, ImportSource } from '../src/types.ts'

type Answer<T = void> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } }
type Scan = Answer<readonly ImportSource[]>
type Outcomes = Answer<readonly ImportResult[]>

const ok = <T>(value: T): Answer<T> => ({ ok: true, value })
const refused = (message: string): Answer<never> => ({ ok: false, error: { code: 'connectors/refused', message } })

const IDLE: CustomServersState = { status: 'idle', revision: '', servers: [], saving: false, failure: undefined, probes: {}, pendingEnable: null }
const FIRST: readonly ImportSource[] = [
  { kind: 'codex', path: '/home/u/.codex/config.toml', state: 'read', servers: [], held: 0 },
  { kind: 'claude-code', path: '/home/u/.claude.json', state: 'missing' },
]
const SECOND: readonly ImportSource[] = [
  { kind: 'codex', path: '/home/u/.codex/config.toml', state: 'missing' },
  { kind: 'claude-code', path: '/home/u/.claude.json', state: 'unreadable', reason: 'syntax' },
]
const PICKS: readonly ImportPick[] = [{ id: 'docs', digest: 'd1' }, { id: 'files', digest: 'd2' }]
const SKIPPED: readonly ImportResult[] = [{ id: 'docs', status: 'skipped' }, { id: 'files', status: 'skipped' }]
const MIXED: readonly ImportResult[] = [{ id: 'docs', status: 'imported' }, { id: 'files', status: 'skipped' }]
const IMPORTED: readonly ImportResult[] = [{ id: 'docs', status: 'imported' }, { id: 'files', status: 'imported' }]

/** Let every continuation that is already due run. */
function settled(): Promise<void> {
  return new Promise((resolve) => { setImmediate(resolve) })
}

function bench() {
  const ctx = new Context()
  const openSection = vi.fn()
  ctx.provide('pluginNavigation', { openBundle: vi.fn(), openList: vi.fn(), openSection })
  const scanImports = vi.fn(async (): Promise<Scan> => ok(FIRST))
  const importServers = vi.fn(async (_picks: readonly ImportPick[]): Promise<Outcomes> => ok(MIXED))
  new TestRemote(ctx, { connectors: { scanImports, importServers } })
  const controller = new ImportServersController(ctx)
  onTestFinished(async () => {
    controller.dispose()
    await ctx.fiber.dispose()
  })
  const customServers = createSnapshotStore<CustomServersState>(IDLE)
  const face = controller.face(customServers)
  const state = () => face.hooks.imports.getSnapshot()
  return {
    controller, face, state, customServers, scanImports, importServers, openSection,
    /** Open the dialog and wait for the list of its scan. */
    async preview(): Promise<void> {
      face.openImport()
      await vi.waitFor(() => { expect(state().phase).toBe('preview') })
    },
  }
}

it.each([true, false])('selects the first imported server after its dialog closes (all imported: %s)', async (complete) => {
  const b = bench()
  b.scanImports.mockResolvedValueOnce(ok([{ kind: 'codex', path: '/home/u/.codex/config.toml', state: 'read', servers: [
    { id: 'docs', digest: 'd1', name: 'docs', disabled: false },
    { id: 'files', digest: 'd2', name: 'files', disabled: false },
  ], held: 0 }]))
  b.importServers.mockResolvedValueOnce(ok(complete ? IMPORTED : MIXED))
  await b.preview()
  b.face.importPicked(PICKS)
  await vi.waitFor(() => { expect(b.state().phase).toBe(complete ? 'closed' : 'done') })
  if (!complete) {
    expect(b.openSection).not.toHaveBeenCalled()
    b.face.closeImport()
  }
  expect(b.openSection).toHaveBeenCalledExactlyOnceWith('connectors', 'server:mcp-server-docs')
})

it('scans once the dialog opens and offers the sources the Host read', async () => {
  const b = bench()
  expect(b.face.hooks.customServers).toBe(b.customServers)
  expect(b.face.hooks.imports).toBe(b.controller.store)
  expect(b.state()).toEqual({ phase: 'closed' })
  b.face.retryScan()
  b.face.importPicked(PICKS)
  expect(b.scanImports).not.toHaveBeenCalled()
  expect(b.importServers).not.toHaveBeenCalled()

  const scan = Promise.withResolvers<Scan>()
  b.scanImports.mockReturnValueOnce(scan.promise)
  b.face.openImport()
  expect(b.state()).toEqual({ phase: 'scanning' })
  b.face.openImport()
  b.face.retryScan()
  b.face.importPicked(PICKS)
  scan.resolve(ok(FIRST))
  await vi.waitFor(() => { expect(b.state().phase).toBe('preview') })
  expect(b.state()).toEqual({ phase: 'preview', scan: 1, sources: FIRST, stale: false, importing: false, failure: undefined })

  b.face.openImport()
  b.face.retryScan()
  expect(b.scanImports).toHaveBeenCalledOnce()
  expect(b.importServers).not.toHaveBeenCalled()
})

it('reports a scan the Host refused, and scans again only on retry', async () => {
  const b = bench()
  b.scanImports.mockResolvedValueOnce(refused('The profile is read-only.'))
  b.face.openImport()
  await vi.waitFor(() => { expect(b.state()).toEqual({ phase: 'failed', message: 'The profile is read-only.', stale: false }) })
  b.face.openImport()
  b.face.importPicked(PICKS)
  expect(b.scanImports).toHaveBeenCalledOnce()

  b.face.retryScan()
  expect(b.state()).toEqual({ phase: 'scanning' })
  await vi.waitFor(() => { expect(b.state()).toMatchObject({ phase: 'preview', scan: 2, sources: FIRST, stale: false }) })
  expect(b.importServers).not.toHaveBeenCalled()
})

it('shows nothing of a scan the dialog closed on, and gives the scan after it another number', async () => {
  const b = bench()
  const early = Promise.withResolvers<Scan>()
  const late = Promise.withResolvers<Scan>()
  b.scanImports.mockReturnValueOnce(early.promise).mockReturnValueOnce(late.promise)
  b.face.openImport()
  b.face.closeImport()
  expect(b.state()).toEqual({ phase: 'closed' })
  b.face.openImport()
  early.resolve(ok(FIRST))
  await settled()
  expect(b.state()).toEqual({ phase: 'scanning' })
  late.resolve(ok(SECOND))
  await vi.waitFor(() => { expect(b.state()).toMatchObject({ phase: 'preview', scan: 3, sources: SECOND }) })

  b.face.closeImport()
  expect(b.state()).toEqual({ phase: 'closed' })
  await b.preview()
  expect(b.state()).toMatchObject({ scan: 5, sources: FIRST })
})

it('imports the picked servers as one call, stays open until the Host answers, and shows each outcome', async () => {
  const b = bench()
  await b.preview()
  const outcomes = Promise.withResolvers<Outcomes>()
  b.importServers.mockReturnValueOnce(outcomes.promise)
  b.face.importPicked(PICKS)
  expect(b.state()).toEqual({ phase: 'preview', scan: 1, sources: FIRST, stale: false, importing: true, failure: undefined })
  b.face.importPicked(PICKS)
  b.face.closeImport()
  expect(b.state()).toMatchObject({ phase: 'preview', importing: true })
  outcomes.resolve(ok(MIXED))
  await vi.waitFor(() => { expect(b.state()).toEqual({ phase: 'done', sources: FIRST, results: MIXED }) })
  expect(b.importServers.mock.calls).toEqual([[PICKS]])

  b.face.importPicked(PICKS)
  b.face.openImport()
  b.face.retryScan()
  expect(b.importServers).toHaveBeenCalledOnce()
  expect(b.scanImports).toHaveBeenCalledOnce()
  b.face.closeImport()
  expect(b.state()).toEqual({ phase: 'closed' })
})

it('closes the dialog when the Host imported every pick, and scans again at the next opening', async () => {
  const b = bench()
  await b.preview()
  b.importServers.mockResolvedValueOnce(ok(IMPORTED))
  b.face.importPicked(PICKS)
  await vi.waitFor(() => { expect(b.state()).toEqual({ phase: 'closed' }) })
  expect(b.scanImports).toHaveBeenCalledOnce()

  await b.preview()
  expect(b.state()).toMatchObject({ scan: 2, sources: FIRST, stale: false })
})

it('keeps the list of an import the Host refused, with its message until the next import', async () => {
  const b = bench()
  await b.preview()
  b.importServers.mockResolvedValueOnce(refused('The configuration file changed.'))
  b.face.importPicked(PICKS)
  await vi.waitFor(() => { expect(b.state()).toMatchObject({ importing: false, failure: 'The configuration file changed.' }) })
  expect(b.state()).toMatchObject({ phase: 'preview', scan: 1, sources: FIRST, stale: false })
  expect(b.scanImports).toHaveBeenCalledOnce()

  const outcomes = Promise.withResolvers<Outcomes>()
  b.importServers.mockReturnValueOnce(outcomes.promise)
  b.face.importPicked(PICKS)
  expect(b.state()).toMatchObject({ phase: 'preview', importing: true, failure: undefined })
  outcomes.resolve(ok(MIXED))
  await vi.waitFor(() => { expect(b.state().phase).toBe('done') })
})

it('scans again when the Host skipped every pick, and says so on the new list until the next import', async () => {
  const b = bench()
  await b.preview()
  b.importServers.mockResolvedValueOnce(ok(SKIPPED))
  b.scanImports.mockResolvedValueOnce(ok(SECOND))
  b.face.importPicked(PICKS)
  await vi.waitFor(() => { expect(b.state()).toMatchObject({ phase: 'preview', scan: 2 }) })
  expect(b.state()).toEqual({ phase: 'preview', scan: 2, sources: SECOND, stale: true, importing: false, failure: undefined })
  expect(b.scanImports).toHaveBeenCalledTimes(2)

  const outcomes = Promise.withResolvers<Outcomes>()
  b.importServers.mockReturnValueOnce(outcomes.promise)
  b.face.importPicked(PICKS)
  expect(b.state()).toMatchObject({ phase: 'preview', stale: false, importing: true })
  outcomes.resolve(ok(MIXED))
  await vi.waitFor(() => { expect(b.state()).toEqual({ phase: 'done', sources: SECOND, results: MIXED }) })
})

it('says that the list was read again also when the scan after the skipped picks succeeds only on a retry', async () => {
  const b = bench()
  await b.preview()
  b.importServers.mockResolvedValueOnce(ok(SKIPPED))
  b.scanImports.mockResolvedValueOnce(refused('The profile is read-only.'))
  b.face.importPicked(PICKS)
  await vi.waitFor(() => { expect(b.state()).toEqual({ phase: 'failed', message: 'The profile is read-only.', stale: true }) })

  b.scanImports.mockResolvedValueOnce(ok(SECOND))
  b.face.retryScan()
  await vi.waitFor(() => { expect(b.state().phase).toBe('preview') })
  expect(b.state()).toEqual({ phase: 'preview', scan: 3, sources: SECOND, stale: true, importing: false, failure: undefined })
})

it('shows nothing of a scan or an import that settles after its disposal', async () => {
  const scanning = bench()
  const scan = Promise.withResolvers<Scan>()
  scanning.scanImports.mockReturnValueOnce(scan.promise)
  scanning.face.openImport()
  scanning.controller.dispose()
  scan.resolve(ok(FIRST))
  await settled()
  expect(scanning.state()).toEqual({ phase: 'scanning' })

  const importing = bench()
  await importing.preview()
  const outcomes = Promise.withResolvers<Outcomes>()
  importing.importServers.mockReturnValueOnce(outcomes.promise)
  importing.face.importPicked(PICKS)
  importing.controller.dispose()
  outcomes.resolve(ok(SKIPPED))
  await settled()
  expect(importing.state()).toMatchObject({ phase: 'preview', importing: true })
  expect(importing.scanImports).toHaveBeenCalledOnce()
})
