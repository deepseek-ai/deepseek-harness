/**
 * Web snapshot: the optional session auto-resume bundle continues a Session
 * whose Turn a Host shutdown interrupted. The scenario seeds the interrupted
 * Turn and its storage marker, switches the bundle on live, and records the
 * continuation Turn the bundle starts with its logged continuation request.
 * Record: DSH_SNAPSHOT=record writes the current Session generation; a keyless
 * DSH_SNAPSHOT=refresh then writes the system-prompt and tool-schema pins.
 */
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { expect, it, onTestFailed } from 'vitest'
import { SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import { autoResumeDomain, CONTINUATION_TEXT } from '../../../packages/experimental/session-auto-resume/src/domain.ts'
import {
  assertFixtureInventory, launchWebScaffold, recordFixture, renderSeedFixture, parseSeedFixture, seedSession,
  selectedSessionFixture, watchConsole, webSnapshotMode,
} from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const DIR = fileURLToPath(new URL('../../../snapshots/web/session-auto-resume', import.meta.url))
const FIXTURE = join(DIR, `session.v${SESSION_FORMAT_VERSION}.jsonl`)
const BUNDLE_DIR = fileURLToPath(new URL('../../../packages/experimental/session-auto-resume', import.meta.url))
const BUNDLE = '@deepseek-ai/dsh-session-auto-resume'
const MODE = webSnapshotMode()
const SESSION = 'auto-resume-release-notes'
const TITLE = 'Release notes draft'

/** The interrupted Turn a Host shutdown left behind: the question was sent, the Agent was disposed before answering. */
const INTERRUPTED_SEED = [
  JSON.stringify({ version: SESSION_FORMAT_VERSION, isSeeded: false, createdAt: 0, cwd: '{{cwd}}', delegationDepth: 0, type: 'session', id: '{{session:1}}' }),
  JSON.stringify({ type: 'turn/start', data: { turn: 1 } }),
  JSON.stringify({ type: 'step/start', data: { turn: 1, step: 1 } }),
  JSON.stringify({
    type: 'system/message', surfaceOp: 'append',
    data: { turn: 1, step: 1, message: { role: 'system', content: [{ type: 'text', text: '{{system}}' }], source: { kind: 'system-prompt' }, id: '{{message:1}}' } },
  }),
  JSON.stringify({
    type: 'user/message', surfaceOp: 'append',
    data: { content: [{ type: 'text', text: 'Without calling any tools, draft a one-sentence release note for the session recovery card.' }], source: { kind: 'user', rpcId: '{{rpc:1}}' }, role: 'user', id: '{{message:2}}' },
  }),
  JSON.stringify({ type: 'session/title', data: { title: TITLE, messageSeqs: [3], source: { kind: 'fallback' } } }),
  JSON.stringify({ type: 'step/end', data: { turn: 1, step: 1 } }),
  JSON.stringify({ type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'disposed' } } } }),
  '',
].join('\n')

/**
 * The seed the scenario starts from: in replay, the committed fixture's events through the interrupted Turn, so the
 * fixture alone owns the input; in record, the authored seed above.
 * @returns seed fixture text ending at the interrupted Turn's `turn/end`.
 */
async function seedText(): Promise<string> {
  if (MODE === 'record') return INTERRUPTED_SEED
  const recorded = parseSeedFixture(await readFile(await selectedSessionFixture(FIXTURE), 'utf8'))
  const end = recorded.events.findIndex(event => event.type === 'turn/end')
  return renderSeedFixture(recorded.headerLine, recorded.events.slice(0, end + 1))
}

it('continues a Session a Host shutdown interrupted once the bundle is switched on', async () => {
  const seed = await seedText()
  const scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: BUNDLE_DIR, enabled: false }] },
    ...(MODE === 'record' ? {} : { replayFixture: FIXTURE, compareReplaySession: true }),
  })
  let browser: Browser | undefined
  try {
    const sessionId: SessionId = await seedSession(scaffold, seed, SESSION)
    // The marker the bundle wrote when the Turn opened in the previous Host process, which settled.
    const domain = await scaffold.ctx.storageDomain.open(autoResumeDomain)
    await domain.table('running').put(sessionId, { title: TITLE })
    await domain.close()

    browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    onTestFailed(() => saveFailureShot(page, 'web-e2e-session-auto-resume'))
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.locator('[role="treeitem"]').first().click()
    await page.locator('[role="treeitem"]').nth(1).click()

    const settled = scaffold.whenTurnSettled()
    const enabled = await scaffold.ctx.pluginManager.setBundleEnabled(BUNDLE, true)
    expect(enabled).toMatchObject({ application: 'applied', enabled: true })
    expect(await settled).toBe(sessionId)
    const card = page.getByRole('region', { name: 'Session recovery' })
    await card.getByRole('heading', { name: 'Continued 1 session' }).waitFor({ timeout: 20_000 })
    await card.getByRole('button', { name: `Open session: ${TITLE}` }).waitFor({ timeout: 20_000 })
    await page.getByText('Execution requested').first().waitFor({ timeout: 20_000 })

    const session = scaffold.ctx.agents.get(sessionId)?.session
    if (session === undefined) throw new Error('the resumed Session has no live Agent')
    const events = session.snapshotEvents()
    const continuation = events.filter(event => event.type === 'user/message' && event.data.source.kind === 'session-auto-resume')
    expect(continuation.map(event => event.type === 'user/message' ? event.data.content : [])).toEqual([[{ type: 'text', text: CONTINUATION_TEXT }]])
    const turn = events.slice(events.findLastIndex(event => event.type === 'turn/start'))
    expect(turn.filter(event => event.type === 'tool/call'), 'the continued turn answers without tools').toEqual([])
    expect(turn.find(event => event.type === 'turn/end')).toMatchObject({ data: { reason: { kind: 'completed' } } })
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
    // Every check precedes the write, so a failed record run leaves no fixture behind.
    if (MODE === 'record') await recordFixture(scaffold, sessionId, FIXTURE)
  } finally {
    try {
      await browser?.close()
    } finally {
      await scaffold.close()
    }
  }
}, 240_000)

it.skipIf(MODE === 'record')('keeps a closed fixture inventory', async () => {
  await assertFixtureInventory(DIR, [basename(FIXTURE), 'system-prompt.expected.md', 'tool-schemas.expected.json'])
})
