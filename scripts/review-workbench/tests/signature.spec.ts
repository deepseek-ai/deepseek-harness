/** TypeScript presentation must preserve literal values and original source positions. */
import { test, type TestContext } from 'vitest'
import assert from 'node:assert/strict'
import { formatSignature } from '../src/signature.ts'
import { fixture } from './fixture.ts'
import { buildReport } from '../src/report.ts'
import { Repository } from '../src/git.ts'
import { render } from '../src/html.ts'
import type { Pull } from '../src/types.ts'

test('a long union gets distinct, indented alternatives and keeps quoted whitespace', async () => {
  const source =
    "export type Request = { readonly op: 'read  file'; readonly path: string } | { readonly op: 'write'; readonly destination: { path: string; content: Uint8Array }; readonly overwrite: boolean }"
  const signature = await formatSignature(source, 'statement')
  assert.match(signature, /Request =\n  \| \{/)
  assert.equal(signature.match(/^  \| /gm)?.length, 2)
  assert.match(signature, /'read  file'/)
  assert.match(signature, /\n +readonly destination:/)
})

test('long wrapped signatures keep their own tokens and exclude synthetic wrappers', async () => {
  const args =
    'source: ReadonlyArray<Record<string, unknown>>, signal: AbortSignal, options: Readonly<Config>'
  const result = await formatSignature(`open(${args}): Promise<Response>`, 'member')
  assert.match(result, /^open\(\n  source:/)
  assert.match(result, /Promise<Response>$/)
  assert.doesNotMatch(result, /class Signature/)
  const binding = await formatSignature(`load: (${args}) => Promise<Response>`, 'binding')
  assert.match(binding, /^load: \(\n/)
  assert.doesNotMatch(binding, /declare const/)
})

test('formatting preserves the Git coordinates of each side and escapes declaration text in both views', async (t) => {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const file = 'packages/a/b/src/request.ts'
  const repo = new Repository(f.dir)
  const change = (value: string) => {
    f.add(file, value)
    f.git('add', file)
    f.git('commit', '--quiet', '-m', 'Change type')
    return repo.resolve('HEAD')
  }
  const base = change("export type Request = { readonly op: 'read file'; path: string }\n")
  const head = change(
    "/** Request variants. */\nexport type Request = { readonly op: 'read  file'; path: string } | { readonly op: 'write'; readonly payload: '</script><script>oops</script>' }\n",
  )
  const pull: Pull = {
    number: 91,
    baseRefOid: base,
    headRefOid: head,
    baseRefName: 'base',
    headRefName: 'head',
    title: 'Test',
    state: 'open',
    isDraft: false,
  }
  const report = buildReport(repo, pull)
  assert.equal(report.declarations.length, 1)
  assert.equal(report.declarations[0]!.baseLine, 1)
  assert.equal(report.declarations[0]!.headLine, 2)
  const html = await render({ initial: 91, repository: 'example/project', layers: [pull] }, [report], true)
  assert(!html.includes('<script>oops</script>'))
  assert(html.includes('read  file'))
  assert(html.includes('View context · L2'))
  assert(html.includes('<del class="signature-line remove">'))
  assert(html.includes('<ins class="signature-line add">'))
  assert(html.includes('class="lit"'))
  assert(html.includes('class="kw"'))
  assert(html.includes('class="type"'))
})

async function signaturePreview(t: TestContext, before: string, after: string) {
  const f = fixture()
  t.onTestFinished(f.dispose)
  const pull: Pull = {
    number: 91, baseRefOid: f.base, headRefOid: f.head, baseRefName: 'base', headRefName: 'head',
    title: 'Test', state: 'open', isDraft: false,
  }
  const report = buildReport(new Repository(f.dir), pull)
  const source = report.declarations[0]!.source
  report.declarations = [{ name: 'Tag', scope: 'entry', form: 'statement', source, before, after }]
  const html = await render({ initial: 91, repository: 'example/project', layers: [pull] }, [report], true)
  return html.split('<script id="payload"')[0]!
}

test('the static API diff highlights word changes without interpreting source as markup', async (t) => {
  const html = await signaturePreview(t, "export type Tag = 'a & b <old>'", "export type Tag = 'a & b <new>'")
  assert(html.includes('a &amp; b &lt;<mark>old</mark>&gt;'))
  assert(html.includes('a &amp; b &lt;<mark>new</mark>&gt;'))
})

test('large API changes retain both full signatures when line alignment exceeds its budget', async (t) => {
  const tags = (name: string) => 'export type Tag = ' + Array.from({ length: 129 }, (_, i) => `'${name}${i}'`).join(' | ')
  const html = await signaturePreview(t, tags('old'), tags('new'))
  assert.equal(html.match(/signature-line remove/g)?.length, 130)
  assert.equal(html.match(/signature-line add/g)?.length, 130)
  assert(html.includes('old128') && html.includes('new128'))
})
