/** Replay an accepted page card and its background Agent Mode request. */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-action-cards'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import {
  normalizeSessionSnapshot, normalizedSystemPrompts, normalizedToolSchemas, reconcileCatalogCreationTimes, redactSessionSnapshotIds,
} from '@deepseek-ai/dsh-session-snapshot'
import {
  assertFinalWorkspaceSnapshot, fixtureUserPrompts, launchWebScaffold, normalizeWebSessionVolatiles,
  rawSessionLog, readPersistedEvents, recordedSessionFixturePath, selectedSessionFixture, webSnapshotMode,
} from './scaffold.ts'
import { REPO_ROOT } from './support.ts'

const directory = fileURLToPath(new URL('../../../snapshots/web/creator-bundle-delivery', import.meta.url))

it.skipIf(webSnapshotMode() === 'record')('declines installation when Creator finishes with only a reply', async () => {
  const paths = await Promise.all(['session.v4.jsonl', 'session.1.v4.jsonl'].map(file => selectedSessionFixture(join(directory, file))))
  const scaffold = await launchWebScaffold({
    actionCards: true, replayFixture: paths[0]!, replayChildFixtures: [paths[1]!], compareReplaySession: false,
  })
  onTestFinished(() => scaffold.close())
  const { ctx, workspaceCwd } = scaffold
  const { sessionId } = await ctx.sessionController.create({ cwd: workspaceCwd })
  const parent = ctx.agents.get(sessionId)!
  const prompt = fixtureUserPrompts(await readFile(paths[0]!, 'utf8'))[0]!
  parent.followup(createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }))
  await parent.whenIdle()
  const [card] = Object.values(ctx.actionCards.view(parent.session).proposals)
  if (card?.action !== 'create_personalized_page') throw new Error('Missing page proposal')
  let creator: Session | undefined
  const finished = Promise.withResolvers<string>()
  ctx.on('session/created', (session) => { if (session.header.parentSession === parent.id) creator = session })
  ctx.on('session/event', (session, event) => {
    if (session !== parent.session || event.type !== 'action-cards/decision' || event.data.cardId !== card.cardId) return
    if (event.data.phase !== 'creating') finished.resolve(event.data.phase)
  })
  expect(await ctx.actionCards.act(parent, card.cardId, 'create', { slot: 'page' })).toEqual({ status: 'accepted' })
  expect(await finished.promise).toBe('failed')
  if (creator === undefined) throw new Error('Missing Creator session')
  const name = ctx.actionCards.view(parent.session).decisions[card.cardId]?.data?.bundleName
  if (typeof name !== 'string') throw new Error('Missing reserved plugin name')
  const runId = name.slice('@dsh-local/view-'.length)
  const taskDirectory = ctx.workingDirectory.get(creator)
  expect(creator.header.agentPreset).toBe('ptc')
  const creatorSkills = creator.snapshotEvents().flatMap(event =>
    event.type === 'user/message' && event.data.source.kind === 'skill-catalog'
      ? event.data.source.entries.map(entry => entry.name) : [])
  expect(creatorSkills).toContain('dsh-doc')
  expect(creatorSkills).toContain('official-plugins')
  expect(creatorSkills).toContain('personalized-pages')
  expect(taskDirectory).toBe(join(workspaceCwd, '.dsh-created-plugins', runId))
  expect(creator.snapshotEvents().find(event => event.type === 'turn/end')).toMatchObject({ data: { reason: { kind: 'completed' } } })
  await assertFinalWorkspaceSnapshot(directory, taskDirectory)
  expect(await ctx.pluginManager.listBundles({ names: [name] })).toEqual([])

  const sessions = [parent.session, creator]
  await ctx.sessions.flush(parent.session)
  for (const session of sessions) expect(await readPersistedEvents(scaffold, session.id)).toEqual(session.snapshotEvents())
  const raw = sessions.map(session => normalizeWebSessionVolatiles(rawSessionLog(session), workspaceCwd, 'workspace')
    .replaceAll(runId, '{{creatorId}}').replaceAll(REPO_ROOT, '{{sourceRoot}}'))
  const context = { sessionIds: sessions.map(session => session.id), cwd: workspaceCwd }
  const [tools] = normalizedToolSchemas(raw[1]!, context)
  expect(tools).toEqual([expect.objectContaining({ name: 'run_code' })])
  const [system] = normalizedSystemPrompts(raw[1]!, context)
  expect(system).toContain('tools.apply_patch:')
  expect(system).toContain('tools.send_message:')
  expect(system).toContain('tools.cordis_inspect:')
  expect(system).not.toContain('tools.structured_output:')
  reconcileCatalogCreationTimes(raw, 'validate')
  const logs = redactSessionSnapshotIds(raw).map(log => normalizeSessionSnapshot(log, context, { identityMode: 'preserve' }))
  for (const [index, log] of logs.entries()) {
    const path = recordedSessionFixturePath(paths[index]!, sessions[index]!.header.version)
    if (scaffold.mode === 'refresh') await writeFile(path, log)
    expect(log).toBe(await readFile(path, 'utf8'))
  }
})
