import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { inspect } from 'node:util'
import { credentialRef, isCredentialKeySegment, isCredentialRefName } from '@deepseek-ai/dsh-credentials'
import { LocalCredentialProvider, parseCredentialsDocument } from '../src/index.ts'
import {
  CredentialsDocumentError,
  credentialsDocumentFailureOf,
  MAX_FAILURE_KEY_CHARS,
  parseCredentialsDocumentFailure,
  resetCredentialsDocument,
} from '../src/document-recovery.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  vi.restoreAllMocks()
  while (cleanups.length > 0) await cleanups.pop()!()
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-credentials-recovery-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function rejection(text: string, filename = '/home/.dsh/.credentials.yaml'): CredentialsDocumentError {
  try {
    parseCredentialsDocument(text, filename)
  } catch (error) {
    if (error instanceof CredentialsDocumentError) return error
    throw error
  }
  throw new Error('the document was accepted')
}

describe('rejected document', () => {
  it.each([
    // The parser reports an unterminated quote where the text ends.
    ['malformed YAML', 'version: 1\nrefs:\n  A: "open\n', { kind: 'syntax', line: 4, column: 1 }],
    ['duplicate keys', 'version: 1\nrefs:\n  A: one\n  A: two\n', { kind: 'syntax', line: 4, column: 3 }],
    ['a newer version', 'version: 2\nrefs: {}\n', { kind: 'version' }],
    ['a quoted version', 'version: "1"\nrefs: {}\n', { kind: 'version' }],
    ['a reference name that starts with a digit', 'version: 1\nrefs:\n  1key: value\n', { kind: 'entry', section: 'refs', line: 3, column: 3 }],
    ['a reference with a non-string value', 'version: 1\nrefs:\n  A: 123\n', { kind: 'entry', section: 'refs', key: 'A' }],
    ['a reference with an empty value', 'version: 1\nrefs:\n  A: ""\n', { kind: 'entry', section: 'refs', key: 'A' }],
    ['an unscoped record key', 'version: 1\nrecords:\n  codex:\n    kind: grant\n    payload: 1\n',
      { kind: 'entry', section: 'records', line: 3, column: 3 }],
    ['a record with an unknown kind', 'version: 1\nrecords:\n  a/b:\n    kind: token\n', { kind: 'entry', section: 'records', key: 'a/b' }],
    ['a record with an unknown field', 'version: 1\nrecords:\n  a/b:\n    kind: grant\n    payload: 1\n    extra: 2\n',
      { kind: 'entry', section: 'records', key: 'a/b' }],
    ['a record payload JSON cannot hold', 'version: 1\nrecords:\n  a/b:\n    kind: grant\n    payload:\n      ratio: .inf\n',
      { kind: 'entry', section: 'records', key: 'a/b' }],
    ['a record env name outside the grammar', 'version: 1\nrecords:\n  a/b:\n    kind: api-key\n    env:\n      not-a-ref: x\n',
      { kind: 'entry', section: 'records', key: 'a/b' }],
    ['a sequence root', '- A\n', { kind: 'content' }],
    ['a non-mapping section', 'version: 1\nrefs: nope\n', { kind: 'content' }],
    ['an unrecognized flat layout', 'A: [nope]\n', { kind: 'content' }],
  ])('classifies %s', (_case, text, issue) => {
    const error = rejection(text)
    expect(error.name).toBe('CredentialsDocumentError')
    expect(error.code).toBe('CREDENTIALS_DOCUMENT_INVALID')
    expect(error.path).toBe('/home/.dsh/.credentials.yaml')
    expect(error.issue).toEqual(issue)
  })

  it('ends every rejection with the two ways to recover', () => {
    expect(rejection('version: 2\n').message.split('\n').at(-1)).toBe(
      'Fix the file, or rename it to start with no saved credentials; sign-ins and API keys then need to be set up again.',
    )
  })

  it('carries no stored value in the message, the fields, or the cross-process form', () => {
    const secret = 'sk-live-DO-NOT-LOG-abcdef123456'
    for (const text of [`version: 1\nrefs:\n  A: "${secret}\n`, `version: 1\nrefs:\n  A: [${secret}]\n`]) {
      const error = rejection(text)
      expect(JSON.stringify([error.message, error.issue, credentialsDocumentFailureOf(error)])).not.toContain(secret)
    }
  })

  it('fails boot with the same typed rejection', async () => {
    const path = join(await tempDir(), '.credentials.yaml')
    await writeFile(path, 'version: 1\nrefs:\n  1key: value\n', { mode: 0o600 })
    const failure: unknown = await new Context().plugin(LocalCredentialProvider, { path, watch: false })
      .then(() => undefined, (error: unknown) => error)
    expect(failure).toBeInstanceOf(CredentialsDocumentError)
    expect(credentialsDocumentFailureOf(failure)).toEqual({ path, issue: { kind: 'entry', section: 'refs', line: 3, column: 3 } })
  })
})

describe('document text in a rejection', () => {
  const SECRET = 'sk-probe-SECRET-0123456789'
  const anchored = `refs:\n  A: &s ${SECRET}\n`

  // An alias, or a key and a value written the wrong way round, puts a stored value where a name,
  // a version, or a tag belongs. None of these rejections may repeat it.
  it.each([
    ['the version', `${anchored}version: *s\n`, { kind: 'version' }, /declares a version this build does not recognize; this build reads version 1/],
    ['a record kind', `version: 1\n${anchored}records:\n  a/b:\n    kind: *s\n`,
      { kind: 'entry', section: 'records', key: 'a/b' }, /record "a\/b" in .* has an unknown kind; expected "api-key" or "grant"/],
    ['a record field name', `version: 1\n${anchored}records:\n  a/b:\n    kind: grant\n    payload: 1\n    *s : 2\n`,
      { kind: 'entry', section: 'records', key: 'a/b' }, /has an unknown field at line 8, column 5; allowed fields: kind, payload/],
    ['a record env name', `version: 1\n${anchored}records:\n  a/b:\n    kind: api-key\n    env:\n      *s : x\n`,
      { kind: 'entry', section: 'records', key: 'a/b' }, /has an env name at line 8, column 7 that is not an environment variable name/],
    ['a reference name', `version: 1\n${anchored}  *s : other\n`,
      { kind: 'entry', section: 'refs', line: 4, column: 3 }, /an entry under "refs" in .* at line 4, column 3 has a name that is not a credential reference/],
    ['a record key', `version: 1\n${anchored}records:\n  *s :\n    kind: grant\n    payload: 1\n`,
      { kind: 'entry', section: 'records', line: 5, column: 3 }, /an entry under "records" in .* at line 5, column 3 has a name that is not of the form "<scope>\/<id>"/],
    ['a reference name written where the value belongs', `version: 1\nrefs:\n  ${SECRET}: DEEPSEEK_API_KEY\n`,
      { kind: 'entry', section: 'refs', line: 3, column: 3 }, /at line 3, column 3 has a name that is not a credential reference/],
  ])('does not repeat a stored value used as %s', (_case, text, issue, message) => {
    const error = rejection(text)
    expect(error.issue).toEqual(issue)
    expect(error.message).toMatch(message)
    // `inspect` walks the cause chain the way the Desktop diagnostic does.
    expect(`${inspect(error, { depth: 6 })}\n${JSON.stringify(credentialsDocumentFailureOf(error))}`).not.toContain(SECRET)
  })

  it.each([
    ['a value that starts with an asterisk', 'version: 1\nrefs:\n  MY_KEY: *valueStartingWithAsterisk\n'],
    ['a name that starts with an asterisk', 'version: 1\nrefs:\n  *valueStartingWithAsterisk : x\n'],
    ['a version that starts with an asterisk', 'version: *valueStartingWithAsterisk\n'],
  ])('rejects an alias without an anchor as an unreadable document and does not repeat it: %s', (_case, text) => {
    const error = rejection(text)
    expect(error.code).toBe('CREDENTIALS_DOCUMENT_INVALID')
    expect(error.issue).toEqual({ kind: 'content' })
    expect(error.message).toMatch(/holds YAML aliases that cannot be resolved\nFix the file, or rename it/)
    expect(`${inspect(error, { depth: 6 })}\n${JSON.stringify(credentialsDocumentFailureOf(error))}`).not.toContain('valueStartingWithAsterisk')
  })

  it.each([
    ['2', 'declares version 2;'],
    ['999', 'declares version 999;'],
    ['1000', 'declares a version this build does not recognize;'],
    ['-1', 'declares a version this build does not recognize;'],
    ['1.5', 'declares a version this build does not recognize;'],
    ['"1"', 'declares a version this build does not recognize;'],
  ])('names version %s only when it is a small integer', (version, text) => {
    expect(rejection(`version: ${version}\nrefs: {}\n`).message).toContain(text)
  })

  it.each([
    ['a section written as an alias', 'OTHER: &r\n  1key: value\nversion: 1\nrefs: *r\n'],
    ['a name that is not a scalar', 'version: 1\nrefs:\n  ? [a, b]\n  : value\n'],
  ])('rejects an entry name it cannot locate without a position: %s', (_case, text) => {
    const error = rejection(text)
    expect(error.issue).toEqual({ kind: 'entry', section: 'refs' })
    expect(error.message).toMatch(/an entry under "refs" in \S+ has a name that is not a credential reference/)
  })
})

describe('credentialsDocumentFailureOf', () => {
  it('finds the rejection behind a cause chain and aggregated errors', () => {
    const error = rejection('version: 2\n')
    const startup = new Error('startup failed', {
      cause: new AggregateError([new Error('another plugin'), new Error('wrapped', { cause: error })], 'Plugin activation failures'),
    })
    expect(credentialsDocumentFailureOf(startup)).toEqual({ path: error.path, issue: { kind: 'version' } })
  })

  it('matches a rejection raised by another copy of the package', () => {
    const foreign = Object.assign(new Error('rejected'), {
      name: 'CredentialsDocumentError', code: 'CREDENTIALS_DOCUMENT_INVALID', path: '/x/.credentials.yaml', issue: { kind: 'content' },
    })
    expect(credentialsDocumentFailureOf(foreign)).toEqual({ path: '/x/.credentials.yaml', issue: { kind: 'content' } })
  })

  it('leaves out an entry name longer than the limit instead of dropping the failure', () => {
    const key = 'K'.repeat(MAX_FAILURE_KEY_CHARS + 40)
    const error = rejection(`version: 1\nrefs:\n  ${key}: 1\n`)
    expect(error.issue).toEqual({ kind: 'entry', section: 'refs', key })
    expect(credentialsDocumentFailureOf(error)?.issue).toEqual({ kind: 'entry', section: 'refs' })
  })

  it.each([
    ['an unrelated error', new Error('listen EADDRINUSE')],
    ['a reset failure', new CredentialsDocumentError('busy', 'CREDENTIALS_DOCUMENT_RESET_FAILED', { path: '/x' })],
    ['a non-error value', 'CredentialsDocumentError'],
    ['a same-named error without a path or an issue',
      Object.assign(new Error('rejected'), { name: 'CredentialsDocumentError', code: 'CREDENTIALS_DOCUMENT_INVALID' })],
    ['a self-referential cause', (() => { const error = new Error('loop'); error.cause = error; return error })()],
  ])('finds nothing in %s', (_case, value) => {
    expect(credentialsDocumentFailureOf(value)).toBeUndefined()
  })
})

describe('parseCredentialsDocumentFailure', () => {
  it('accepts a syntax issue without a position', () => {
    expect(parseCredentialsDocumentFailure({ path: '/x', issue: { kind: 'syntax' } })).toEqual({ path: '/x', issue: { kind: 'syntax' } })
    expect(parseCredentialsDocumentFailure({ path: '/x', issue: { kind: 'syntax', line: 5 } }))
      .toEqual({ path: '/x', issue: { kind: 'syntax', line: 5 } })
  })

  it.each([
    ['refs', 'DEEPSEEK_API_KEY', true], ['refs', '_x9', true], ['refs', '1key', false], ['refs', 'sk-live-abc', false],
    ['refs', 'a/b', false], ['refs', 'A\nReason: forged', false], ['refs', '', false],
    ['records', 'llm-pi-ai/codex', true], ['records', 'a/b', true], ['records', 'codex', false], ['records', 'a/b/c', false],
    ['records', 'A/b', false], ['records', 'a/-b', false], ['records', 'sk-live-abc', false],
  ] as const)('shows a %s entry name %j only when it fits the grammar: %s', (section, key, shown) => {
    // The patterns repeat the grammar of dsh-credentials; this keeps the two from drifting apart.
    const segments = key.split('/')
    expect(section === 'refs' ? isCredentialRefName(key) : segments.length === 2 && segments.every(isCredentialKeySegment)).toBe(shown)
    expect(parseCredentialsDocumentFailure({ path: '/x', issue: { kind: 'entry', section, key, line: 4, column: 3 } })).toEqual({
      path: '/x', issue: { kind: 'entry', section, ...shown ? { key } : {}, line: 4, column: 3 },
    })
  })

  it('leaves out an entry name that is not a string', () => {
    expect(parseCredentialsDocumentFailure({ path: '/x', issue: { kind: 'entry', section: 'refs', key: 7 } }))
      .toEqual({ path: '/x', issue: { kind: 'entry', section: 'refs' } })
  })

  it('keeps only declared fields', () => {
    expect(parseCredentialsDocumentFailure({
      path: '/x', extra: 1, issue: { kind: 'syntax', line: 5, column: 1, source: 'secret' },
    })).toEqual({ path: '/x', issue: { kind: 'syntax', line: 5, column: 1 } })
  })

  it.each([
    ['a missing path', { issue: { kind: 'content' } }],
    ['a missing issue', { path: '/x' }],
    ['an issue that is not an object', { path: '/x', issue: 'syntax' }],
    ['an empty path', { path: '', issue: { kind: 'content' } }],
    ['an unknown issue kind', { path: '/x', issue: { kind: 'other' } }],
    ['a fractional position', { path: '/x', issue: { kind: 'syntax', line: 1.5 } }],
    ['an unknown section', { path: '/x', issue: { kind: 'entry', section: 'env', key: 'A' } }],
    ['an entry position that is not a positive integer', { path: '/x', issue: { kind: 'entry', section: 'refs', line: 0 } }],
    ['a non-object', 'failure'],
  ])('rejects %s', (_case, value) => {
    expect(parseCredentialsDocumentFailure(value)).toBeUndefined()
  })
})

describe('resetCredentialsDocument', () => {
  it('renames the document beside itself and the next boot starts with an empty store', async () => {
    const dir = await tempDir()
    const path = join(dir, '.credentials.yaml')
    const text = 'version: 1\nrefs:\n  1key: value\n'
    await writeFile(path, text, { mode: 0o600 })
    vi.spyOn(Date, 'now').mockReturnValue(1_797_388_245_123)
    const backup = await resetCredentialsDocument(path)
    expect(backup).toBe(`${path}.bak-1797388245123`)
    expect(await readdir(dir)).toEqual([basename(backup!)])
    expect(await readFile(backup!, 'utf8')).toBe(text)
    if (process.platform !== 'win32') expect((await stat(backup!)).mode & 0o777).toBe(0o600)
    const ctx = new Context()
    const fiber = ctx.plugin(LocalCredentialProvider, { path, watch: false })
    cleanups.push(async () => { await fiber.dispose() })
    await fiber
    expect(await ctx.credentials.describe(credentialRef('DSH_CRED_RECOVERY_TEST'))).toMatchObject({ configured: false })
  })

  it('keeps an earlier backup made in the same millisecond', async () => {
    const dir = await tempDir()
    const path = join(dir, '.credentials.yaml')
    vi.spyOn(Date, 'now').mockReturnValue(42)
    await writeFile(path, 'first\n', { mode: 0o600 })
    await resetCredentialsDocument(path)
    await writeFile(path, 'second\n', { mode: 0o600 })
    expect(await resetCredentialsDocument(path)).toBe(`${path}.bak-42-1`)
    expect(await readFile(`${path}.bak-42`, 'utf8')).toBe('first\n')
    expect(await readFile(`${path}.bak-42-1`, 'utf8')).toBe('second\n')
  })

  it('reports an absent document without creating anything', async () => {
    const dir = await tempDir()
    expect(await resetCredentialsDocument(join(dir, '.credentials.yaml'))).toBeUndefined()
    expect(await readdir(dir)).toEqual([])
  })

  it('fails with a typed error and keeps the document when the backup name cannot be used', async () => {
    // The document and its lock fit the 255-byte name limit; the longer backup name does not.
    const path = join(await tempDir(), 'c'.repeat(250))
    await writeFile(path, 'version: 1\n', { mode: 0o600 })
    const failure: unknown = await resetCredentialsDocument(path).then(() => undefined, (error: unknown) => error)
    expect(failure).toMatchObject({ name: 'CredentialsDocumentError', code: 'CREDENTIALS_DOCUMENT_RESET_FAILED', path })
    expect(await readFile(path, 'utf8')).toBe('version: 1\n')
  })

  it('fails with a typed error when the document cannot be moved', async () => {
    const path = join(await tempDir(), 'missing-directory', '.credentials.yaml')
    const failure: unknown = await resetCredentialsDocument(path).then(() => undefined, (error: unknown) => error)
    expect(failure).toBeInstanceOf(CredentialsDocumentError)
    expect(failure).toMatchObject({ name: 'CredentialsDocumentError', code: 'CREDENTIALS_DOCUMENT_RESET_FAILED', path })
    expect((failure as Error).cause).toBeInstanceOf(Error)
  })
})
