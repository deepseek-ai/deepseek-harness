import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { publishDesktopRelease, type DesktopPublishEvent, type DesktopPublishOperations, type DesktopRemoteObject } from '@deepseek-ai/dsh-desktop-publisher/desktop-publish.ts'
import type { DesktopUploadPlan } from '../src/desktop-upload-types.ts'

function observed(contents: string): DesktopRemoteObject {
  return { contents, size: Buffer.byteLength(contents), sha512: createHash('sha512').update(contents).digest('base64') }
}
function fixture(environment: 'test' | 'production' = 'test') {
  const objects = new Map<string, DesktopRemoteObject>()
  const writes: string[] = []
  const events: DesktopPublishEvent[] = []
  let tags = 0
  const plan: DesktopUploadPlan = {
    environment, target: 'win-x64', version: '1.0.0', bucket: 'fixture', publicUrl: 'https://example.com/feed/',
    secretIdEnvName: 'ID', secretKeyEnvName: 'KEY', commit: 'a'.repeat(40), dirty: false,
    artifacts: [
      { path: '', filename: 'installer.exe', key: 'bin/installer.exe', contentType: 'application/octet-stream', channelMetadata: false, contents: 'installer' },
      { path: '', filename: 'installer.blockmap', key: 'bin/installer.blockmap', contentType: 'application/octet-stream', channelMetadata: false, contents: 'blockmap' },
      { path: '', filename: 'nightly.yml', key: 'feed/nightly.yml', contentType: 'application/yaml', channelMetadata: true, contents: 'version: 1.0.0\n' },
    ],
  }
  const operations: DesktopPublishOperations = {
    transport: {
      async read(key) { return objects.get(key) ?? null },
      async put(artifact, _digest, forbidOverwrite) {
        if (forbidOverwrite && objects.has(artifact.key)) throw new Error('already exists')
        writes.push(artifact.key)
        objects.set(artifact.key, observed(artifact.contents!))
      },
    },
    async record(event) { events.push(event) },
    async tag() { tags++ },
  }
  return { plan, operations, objects, writes, events, tags: () => tags }
}

it('uploads files before the feed and skips identical bytes on a repeat invocation', async () => {
  const f = fixture()
  await expect(publishDesktopRelease(f.plan, f.operations)).resolves.toEqual({ status: 'complete' })
  expect(f.writes).toEqual(['bin/installer.exe', 'bin/installer.blockmap', 'feed/nightly.yml'])
  await publishDesktopRelease(f.plan, f.operations)
  expect(f.writes).toHaveLength(3)
  expect(f.tags()).toBe(0)
  expect(f.events.find(event => event.key === 'feed/nightly.yml' && event.type === 'put-intent'))
    .toMatchObject({ before: null, after: 'version: 1.0.0\n' })
})

it('recovers an ambiguous binary write without repeating it or publishing the feed early', async () => {
  const f = fixture()
  const put = f.operations.transport.put.bind(f.operations.transport)
  let fail = true
  f.operations.transport.put = async (...args) => {
    await put(...args)
    if (fail) { fail = false; throw new Error('connection lost after server stored bytes') }
  }
  await expect(publishDesktopRelease(f.plan, f.operations)).rejects.toThrow(/connection lost/u)
  expect(f.objects.has('feed/nightly.yml')).toBe(false)
  await publishDesktopRelease(f.plan, f.operations)
  expect(f.writes).toEqual(['bin/installer.exe', 'bin/installer.blockmap', 'feed/nightly.yml'])
})

it('reports published but tag pending and retries only the tag', async () => {
  const f = fixture('production')
  let fail = true
  const tag = f.operations.tag.bind(f.operations)
  f.operations.tag = async () => { if (fail) throw new Error('GitHub unavailable'); await tag() }
  await expect(publishDesktopRelease(f.plan, f.operations)).resolves.toMatchObject({ status: 'published-tag-pending' })
  expect(f.events.at(-1)?.type).toBe('tag-pending')
  fail = false
  await expect(publishDesktopRelease(f.plan, f.operations)).resolves.toEqual({ status: 'complete' })
  expect(f.writes).toHaveLength(3)
  expect(f.tags()).toBe(1)
})

it.each(['binary', 'same-version-feed', 'newer-feed'] as const)('stops on %s conflict', async (kind) => {
  const f = fixture()
  if (kind === 'binary') f.objects.set('bin/installer.exe', observed('different'))
  else f.objects.set('feed/nightly.yml', observed(kind === 'newer-feed' ? 'version: 2.0.0\n' : 'version: 1.0.0\nchanged: true\n'))
  await expect(publishDesktopRelease(f.plan, f.operations)).rejects.toMatchObject({ code: kind === 'newer-feed' ? 'superseded' : 'conflict' })
  expect(f.writes).toHaveLength(0)
})

it.each(['1.0.0-rc.1', '1.0.0-test.20261104.1.1'])('rejects %s before writing when stable already serves its release version', async (version) => {
  const f = fixture('production')
  const plan: DesktopUploadPlan = {
    ...f.plan,
    version,
    artifacts: f.plan.artifacts.map(artifact => artifact.channelMetadata
      ? { ...artifact, filename: 'stable.yml', key: 'feed/stable.yml', contents: `version: ${version}\n` }
      : artifact),
  }
  f.objects.set('feed/stable.yml', observed('version: 1.0.0\n'))
  await expect(publishDesktopRelease(plan, f.operations)).rejects.toMatchObject({ code: 'superseded' })
  expect(f.writes).toEqual([])
  expect(f.tags()).toBe(0)
})

it('rejects a files-only plan and a production build without clean commit evidence', async () => {
  const f = fixture('production')
  await expect(publishDesktopRelease({ ...f.plan, artifacts: f.plan.artifacts.slice(0, 2) }, f.operations)).rejects.toMatchObject({ code: 'invalid-plan' })
  await expect(publishDesktopRelease({ ...f.plan, dirty: true }, f.operations)).rejects.toMatchObject({ code: 'invalid-plan' })
  expect(f.writes).toHaveLength(0)
})

it('stops when a channel changes between preflight and writing', async () => {
  const f = fixture()
  const put = f.operations.transport.put.bind(f.operations.transport)
  f.operations.transport.put = async (...args) => {
    await put(...args)
    f.objects.set('feed/nightly.yml', observed('version: 3.0.0\n'))
  }
  await expect(publishDesktopRelease(f.plan, f.operations)).rejects.toMatchObject({ code: 'remote-changed' })
  expect(f.writes).not.toContain('feed/nightly.yml')
})

it('does not update the channel when readback cannot confirm a binary', async () => {
  const f = fixture()
  f.operations.transport.put = async () => {}
  await expect(publishDesktopRelease(f.plan, f.operations)).rejects.toMatchObject({ code: 'verification-failed' })
  expect(f.events.some(event => event.type === 'feeds-complete')).toBe(false)
})

it('classifies corrupted remote channel metadata separately from an invalid local plan', async () => {
  const f = fixture()
  f.objects.set('feed/nightly.yml', observed('version: invalid\n'))
  await expect(publishDesktopRelease(f.plan, f.operations)).rejects.toMatchObject({ code: 'verification-failed' })
  expect(f.writes).toEqual([])
})

it.each(['version: [private-feed', 'version: 42\n', 'version: invalid-private-version\n'])(
  'rejects invalid channel metadata without exposing its contents: %s', async (contents) => {
    for (const remote of [false, true]) {
      const f = fixture()
      const plan: DesktopUploadPlan = remote ? f.plan : {
        ...f.plan,
        artifacts: f.plan.artifacts.map(artifact => artifact.channelMetadata ? { ...artifact, contents } : artifact),
      }
      if (remote) f.objects.set('feed/nightly.yml', observed(contents))
      await expect(publishDesktopRelease(plan, f.operations)).rejects.toMatchObject({
        code: remote ? 'verification-failed' : 'invalid-plan',
        message: `desktop publish: invalid ${remote ? 'remote' : 'planned'} channel version`,
      })
      expect(f.writes).toEqual([])
      expect(f.tags()).toBe(0)
    }
  },
)

it.each([
  { scenario: 'missing', expectedTimes: [0, 1000] },
  { scenario: 'previous', expectedTimes: [0, 1000] },
  { scenario: 'exhausted', expectedTimes: [0, 1000, 3000, 8000], error: 'remote bytes differ' },
  { scenario: 'unexpected', expectedTimes: [0, 1000, 3000, 8000] },
  { scenario: 'error', expectedTimes: [0], error: 'GET failed' },
])('bounds feed GETs after one PUT: $scenario', async ({ scenario, expectedTimes, error }) => {
  const f = fixture('production')
  const key = 'feed/nightly.yml'
  const old = observed('version: 0.9.0\n')
  if (scenario !== 'missing') f.objects.set(key, old)
  const times: number[] = []
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers({ now: 0 })
  try {
    f.operations.transport.read = async (name) => {
      if (name === key && f.writes.includes(key)) {
        times.push(Date.now())
        if (scenario === 'error') throw new Error('GET failed')
        if (scenario === 'unexpected' && times.length < 4) return observed('other feed')
        if (scenario === 'missing' && times.length === 1) return null
        if (scenario === 'exhausted') return times.length < 4 ? old : observed('x'.repeat(3000) + 'extra')
        if (times.length === 1) return old
      }
      return f.objects.get(name) ?? null
    }
    const result = publishDesktopRelease(f.plan, f.operations)
    const check = error ? expect(result).rejects.toThrow(error) : expect(result).resolves.toEqual({ status: 'complete' })
    await vi.runAllTimersAsync()
    await check
    expect(times).toEqual(expectedTimes)
    expect(f.writes.filter(name => name === key)).toHaveLength(1)
    expect(f.tags()).toBe(error ? 0 : 1)
    expect(warning.mock.calls).toEqual(scenario === 'exhausted' ? [['desktop feed readback:', JSON.stringify('x'.repeat(3000))]] : [])
  } finally { vi.useRealTimers(); warning.mockRestore() }
})
