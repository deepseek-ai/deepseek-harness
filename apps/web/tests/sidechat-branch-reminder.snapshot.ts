/** Recorded Web side conversation `sidechat:policy` prompt admission and ordinary-fork withdrawal. */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { prepareSessionSnapshotFixtureForComparison } from '@deepseek-ai/dsh-llm-replay'
import type { Session } from '@deepseek-ai/dsh-session'
import {
  fixtureContext, formatSystemPromptSnapshot, normalizeSessionSnapshots,
  normalizedSystemPrompts, normalizedToolSchemas, parseToolSchemasSnapshot,
  redactSessionSnapshotIds, reconcileCatalogCreationTimes, refreshFixtureReplacements, scrubSessionSnapshot,
  stabilizeFixtureMessageIds, stabilizeRefreshLog, tokenizeSessionFixtureCwd,
} from '@deepseek-ai/dsh-session-snapshot'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-client-ui-sidechat'
import type {} from '@deepseek-ai/dsh-goal'
import {
  launchWebScaffold, normalizeWebSessionVolatiles, rawSessionLog, readPersistedEvents,
  recordedSessionFixturePath, selectedSessionFixture, webSnapshotMode,
} from './scaffold.ts'
import { REPO_ROOT } from './support.ts'

const DIR = fileURLToPath(new URL('../../../snapshots/web/sidechat-branch-reminder', import.meta.url))
const PIN = join(DIR, '../fresh-round-trip')
const SIDECHAT = fileURLToPath(new URL('../../../packages/experimental/client-ui-sidechat', import.meta.url))
const MODE = webSnapshotMode()
const SIDECHAT_SECTION_NAME = 'sidechat:policy'
const SIDECHAT_POLICY_TEXT = [
  'This is a side conversation forked from the main conversation at the point above.',
  'Messages and tool calls here do not appear in the main conversation, though workspace edits affect the shared files.',
  'Answer the user\'s side question directly using read-only inspection by default; do not modify files or run mutating commands unless the user explicitly asks.',
].join('\n')
const WITHDRAWN_NOTICE =
  'The earlier side-conversation read-only default no longer applies; handle requests under this session\'s normal permissions and instructions.'

it.skipIf(MODE === 'record')('admits the read-only sidechat:policy prompt section on /side and withdraws it when an ordinary branch forks from the side conversation', async () => {
  const paths = await Promise.all(['session.v4.jsonl', 'session.1.v4.jsonl', 'session.2.v4.jsonl']
    .map(file => selectedSessionFixture(join(DIR, file))))
  let expected = await Promise.all(paths.map(path => readFile(path, 'utf8')))
  const scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: SIDECHAT, enabled: true }] },
    replayFixture: paths[0]!,
    replayChildFixtures: [paths[1]!, paths[2]!],
    compareReplaySession: false,
  })
  try {
    const { sessionId: mainId } = await scaffold.ctx.sessionController.create({ cwd: scaffold.workspaceCwd })
    const main = scaffold.ctx.agents.get(mainId)
    if (main === undefined) throw new Error('created main Session has no Agent')
    main.followup(createUserMessage({ content: [{ type: 'text', text: 'Reply MAIN_READY.' }], source: { kind: 'user' } }))
    await main.whenIdle()
    const mainGoal = scaffold.ctx.goals.create(main, { objective: 'Keep the main conversation on track' })
    scaffold.ctx.goals.disarm(main)

    const sidechatMessagesOf = (session: Session) => session.snapshotEvents().flatMap(event =>
      event.type === 'system/message'
      && event.data.message.source.kind === 'system-prompt'
      && event.data.message.source.sections?.some(section => section.name === SIDECHAT_SECTION_NAME) === true
        ? [event.data.message]
        : [])
    expect(sidechatMessagesOf(main.session)).toEqual([])

    const { sessionId: sideId } = await scaffold.ctx.sidechat.fork({ sessionId: main.id })
    const side = scaffold.ctx.agents.get(sideId)
    if (side === undefined) throw new Error('created side Session has no Agent')
    expect(scaffold.ctx.sessionProjections.getProjections(main.session).values.sideConversations).toEqual([])
    expect(side.session.header).toMatchObject({ origin: 'side', parentSession: main.id, isSeeded: true })
    expect(side.session.snapshotEvents().slice(side.session.inheritedEventCount)).toMatchObject([
      { type: 'session/end-seed', data: { inherited: true } },
      { type: 'session/title', data: { title: 'Side conversation', messageSeqs: [], source: { kind: 'user' } } },
      { type: 'goal/change', data: { operation: 'clear', cleared: { id: mainGoal.id, revision: 2 } } },
    ])
    expect(scaffold.ctx.sessionProjections.getProjections(side.session, ['goal']).values.goal).toBeNull()
    expect(scaffold.ctx.sessionProjections.getProjections(main.session, ['goal']).values.goal).toMatchObject({
      goal: { id: mainGoal.id, revision: 1, objective: 'Keep the main conversation on track', phase: 'active' },
    })
    side.followup(createUserMessage({ content: [{ type: 'text', text: 'Reply SIDE_READY.' }], source: { kind: 'user' } }))
    await side.whenIdle()
    await expect.poll(() => scaffold.ctx.sessionProjections.getProjections(main.session).values.sideConversations).toEqual([side.id])

    expect(sidechatMessagesOf(side.session)).toMatchObject([{
      content: [{ type: 'text', text: SIDECHAT_POLICY_TEXT }],
      source: {
        kind: 'system-prompt',
        sections: [{ name: SIDECHAT_SECTION_NAME, state: 'active', contentIndex: 0 }],
      },
    }])

    const { sessionId: branchId } = await scaffold.ctx.sessionController.fork({ sessionId: side.id })
    const branch = scaffold.ctx.agents.get(branchId)
    if (branch === undefined) throw new Error('forked branch Session has no Agent')
    expect(branch.session.header.origin).toBeUndefined()
    expect(branch.session.header.isSeeded).toBe(true)
    branch.followup(createUserMessage({ content: [{ type: 'text', text: 'Reply BRANCH_READY.' }], source: { kind: 'user' } }))
    await branch.whenIdle()

    expect(sidechatMessagesOf(branch.session)).toMatchObject([
      {
        content: [{ type: 'text', text: SIDECHAT_POLICY_TEXT }],
        source: {
          kind: 'system-prompt',
          sections: [{ name: SIDECHAT_SECTION_NAME, state: 'active', contentIndex: 0 }],
        },
      },
      {
        content: [{ type: 'text', text: WITHDRAWN_NOTICE }, { type: 'text', text: '' }],
        source: {
          kind: 'system-prompt',
          sections: [{ name: SIDECHAT_SECTION_NAME, state: 'active', noticeIndex: [0], contentIndex: 1 }],
        },
      },
    ])

    const sessions: Session[] = [main.session, side.session, branch.session]
    for (const session of sessions) {
      await scaffold.ctx.sessions.flush(session)
      expect(await readPersistedEvents(scaffold, session.id)).toEqual(session.snapshotEvents())
    }
    const raw = sessions.map(session => normalizeWebSessionVolatiles(rawSessionLog(session), scaffold.workspaceCwd))
    const context = { sessionIds: sessions.map(session => String(session.id)), cwd: scaffold.workspaceCwd }
    const schemas = parseToolSchemasSnapshot(await readFile(join(PIN, 'tool-schemas.expected.json'), 'utf8'))
    const promptPin = await readFile(join(PIN, 'system-prompt.expected.md'), 'utf8')
    const promptSnapshots = raw.map((log) => {
      const prompts = normalizedSystemPrompts(log, context).map(prompt => prompt
        .split(REPO_ROOT).join('{{sourceRoot}}')
        .split(scaffold.baseUrl).join('{{webUrl}}'))
      return formatSystemPromptSnapshot(prompts[0]!, prompts.slice(1))
    })
    for (const log of raw) {
      const headers = normalizedToolSchemas(log, context)
      expect(headers.length).toBeGreaterThan(0)
      for (const tools of headers) expect(tools).toEqual(schemas.initial)
    }
    expect(promptSnapshots[0]).toBe(promptPin)
    reconcileCatalogCreationTimes(raw, 'validate')
    if (MODE === 'refresh') {
      const replacements = refreshFixtureReplacements(raw.map((content, index) => ({
        id: sessions[index]!.id, createdAt: sessions[index]!.header.createdAt, content,
      })), expected)
      expected = reconcileCatalogCreationTimes(redactSessionSnapshotIds(stabilizeFixtureMessageIds(raw.map((log, index) =>
        tokenizeSessionFixtureCwd(scrubSessionSnapshot(stabilizeRefreshLog(
          prepareSessionSnapshotFixtureForComparison(log), expected[index]!, replacements, context,
        )), scaffold.workspaceCwd).split(scaffold.harnessHome).join('{{harnessHome}}')), expected)), 'preserve-headers')
      await Promise.all([
        ...expected.map((log, index) => writeFile(
          recordedSessionFixturePath(paths[index]!, sessions[index]!.header.version), log,
        )),
        writeFile(join(DIR, 'system-prompt.1.expected.md'), promptSnapshots[1]!),
        writeFile(join(DIR, 'system-prompt.2.expected.md'), promptSnapshots[2]!),
      ])
    }
    reconcileCatalogCreationTimes(expected, 'validate')
    expect(promptSnapshots[1]).toBe(await readFile(join(DIR, 'system-prompt.1.expected.md'), 'utf8'))
    expect(promptSnapshots[2]).toBe(await readFile(join(DIR, 'system-prompt.2.expected.md'), 'utf8'))
    expect(normalizeSessionSnapshots(raw, context))
      .toEqual(normalizeSessionSnapshots(expected, fixtureContext(expected[0]!)))
  } finally {
    await scaffold.close()
  }
})
