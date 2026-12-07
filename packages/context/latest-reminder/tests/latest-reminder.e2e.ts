import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { type SessionEvent } from '@deepseek-ai/dsh-session'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

const driver = fileURLToPath(new URL('./fixtures/driver.ts', import.meta.url))
const configPath = fileURLToPath(new URL('./fixtures/latest-reminder.patch.yml', import.meta.url))
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))

async function jsonlFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const paths = await Promise.all(entries.map(async (entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return jsonlFiles(path)
    return entry.isFile() && entry.name.endsWith('.jsonl') ? [path] : []
  }))
  return paths.flat()
}

describe('latest-reminder through the production headless profile', () => {
  it('records one reminder behind the input of every turn in the process zone', async () => {
    let events: SessionEvent[] = []
    const { stderr } = await runLoaderSmoke({
      label: 'latest-reminder headless smoke',
      tempDirPrefix: 'latest-reminder-e2e-',
      binScript: driver,
      libBinScript: driver,
      configPath,
      tsconfigPath: repoTsconfig,
      env: { TZ: 'Asia/Shanghai' },
      inspect: async (cwd) => {
        const logs = await jsonlFiles(join(cwd, '.sessions'))
        expect(logs).toHaveLength(1)
        const lines = (await readFile(logs[0] as string, 'utf8')).trimEnd().split('\n')
        events = lines.slice(1).map(line => JSON.parse(line) as SessionEvent)
      },
    })
    expect(stderr).not.toContain('UNHANDLED')
    expect(events.filter(event => event.type === 'turn/end')).toHaveLength(2)

    const reminders = events.filter(
      (event): event is SessionEvent<'user/message'> => event.type === 'user/message'
        && event.data.source.kind === 'latest-reminder')
    const inputs = events.filter(
      (event): event is SessionEvent<'user/message'> => event.type === 'user/message' && event.data.source.kind === 'user')
    expect(inputs).toHaveLength(2)
    expect(reminders).toHaveLength(2)
    for (let index = 0; index < reminders.length; index += 1) {
      const reminder = reminders[index]!
      expect(reminder.seq).toBeGreaterThan(inputs[index]!.seq)
      expect(reminder.surfaceOp).toBe('append')
      const text = reminder.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
      expect(text).toMatch(/^<system-reminder>\n\d{4}-\d{2}-\d{2},星期[一二三四五六日],,Web,中文\n<\/system-reminder>$/u)
      expect(reminder.data.source).toEqual({
        kind: 'latest-reminder',
        form: 'snapshot',
        sections: [{ name: 'latest-reminder', text: text.split('\n')[1] }],
      })
    }

    const headers = events.filter(event => event.type === 'request/header')
    expect(JSON.stringify(headers)).not.toContain(',Web,中文')
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)
})
