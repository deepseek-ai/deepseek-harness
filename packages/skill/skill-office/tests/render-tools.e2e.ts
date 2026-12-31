/** Actual skill discovery and Office tool operations through the shipped headless composition. */
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { expect, it } from 'vitest'
import { runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'
import { parseSessionLog } from '@deepseek-ai/dsh-llm-replay'
import { convertedPdfFiles, expectNoRenderContext, officeCalls, officeImages,
  officeModelPatches, officeToolPatches } from './fixtures/real-office.ts'

const repo = fileURLToPath(new URL('../../../../', import.meta.url))
const runtime = process.env.DSH_PRIMARY_RUNTIME
const python = runtime && join(runtime, 'dependencies/python', process.platform === 'win32' ? 'python.exe' : 'bin/python3')

const launch = {
  binScript: join(repo, 'apps/cli/src/bin.ts'), sourceImport: 'tsx/esm' as const, tsconfigPath: join(repo, 'tsconfig.base.json'),
  configPath: 'office.patch.json', processTimeoutMs: 110_000,
  env: { DSH_PRIMARY_RUNTIME: runtime, DSH_PERMISSION_MODE: 'danger-full-access', DSH_TELEMETRY_DISABLED: '1',
    HTTP_PROXY: process.env.DSH_OFFICE_TEST_PROXY, HTTPS_PROXY: process.env.DSH_OFFICE_TEST_PROXY },
}

async function prepareOffice(cwd: string) {
  await writeFile(join(cwd, 'office.patch.json'), JSON.stringify([
    ...officeModelPatches(),
    { insert: [{ id: 'skill-office', name: '@deepseek-ai/dsh-skill-office', config: { assetRoot: join(repo, 'packages/skill/skill-office/assets') } }] },
    ...officeToolPatches(),
    { insert: [{ id: 'workspace-dependencies', name: '@deepseek-ai/dsh-tool-workspace-dependencies', config: { source: runtime! } }] },
    { id: 'session-persistence-jsonl', config: { root: join(cwd, '.sessions'), compression: 'none' } },
  ]))
}

async function sessionEvents(cwd: string) {
  const logs = await readdir(join(cwd, '.sessions'), { recursive: true })
  const path = logs.find(p => p.endsWith('session.v4.jsonl'))
  expect(path).toBeDefined()
  const events = parseSessionLog(await readFile(join(cwd, '.sessions', path!), 'utf8'))
  return events
}

it.skipIf(!process.env.DEEPSEEK_API_KEY || !runtime).each([{ format: 'docx', mode: 'native' }, { format: 'pdf', mode: 'native' }, { format: 'docx', mode: 'ptc' }])('renders $format with document_render in $mode mode', async ({ format, mode }) => {
  let original: Buffer | undefined
  await runLoaderSmoke({
    label: 'Office rendering', tempDirPrefix: 'dsh-office-render-',
    ...launch,
    binArgs: ['--profile', 'headless', '--patch', 'office.patch.json',
      ...mode === 'native' ? ['--patch', join(repo, 'apps/cli/config/examples/native.patch.yml')] : [],
      // This case covers image-only inspection, not source-content verification.
      `Render page 1 of input.${format} and check only that the page image is readable; `
      + 'do not inspect the source document content or metadata, and keep the source file unchanged. Report briefly in English.'],
    async prepare(cwd) {
      await execa(python!, ['-c', "from docx import Document\nd=Document()\nd.add_heading('Quarterly revenue',0)\nd.add_paragraph('Q1: 12; Q2: 18; Total: 30')\nd.save('input.docx')"], { cwd })
      if (format === 'pdf') await execa(python!, ['-c', "from PIL import Image, ImageDraw\nim=Image.new('RGB',(300,200),'white')\nImageDraw.Draw(im).rectangle((30,30,150,100),fill='black')\nim.save('input.pdf','PDF')"], { cwd })
      await prepareOffice(cwd)
      original = await readFile(join(cwd, `input.${format}`))
    },
    async inspect(cwd) {
      expect(await readFile(join(cwd, `input.${format}`))).toEqual(original)
      const events = await sessionEvents(cwd)
      const calls = events.flatMap((event) => {
        if (event.type === 'tool/call') return [event.data]
        if (event.type === 'tool/ptc-dispatch') return [{ name: event.data.name, arguments: JSON.stringify(event.data.arguments) }]
        return []
      })
      const renders = officeCalls(events).filter(call => call.name === 'document_render')
      expect(renders.length, JSON.stringify(calls)).toBeGreaterThan(0)
      expect(officeImages(events).length, JSON.stringify(calls)).toBeGreaterThan(0)
    },
  })
})

it.skipIf(!process.env.DEEPSEEK_API_KEY || !runtime)('keeps Office skills and the renderer unloaded for an ordinary task', async () => {
  await runLoaderSmoke({
    ...launch,
    label: 'ordinary task with Office routing', tempDirPrefix: 'dsh-office-unused-',
    binArgs: ['--profile', 'headless', '--patch', join(repo, 'apps/cli/config/examples/native.patch.yml'),
      '--patch', 'office.patch.json', 'What is 17 times 23? Reply with just the integer.'],
    prepare: prepareOffice,
    async inspect(cwd) {
      const events = await sessionEvents(cwd)
      const officeCtx = new Context()
      try {
        await officeCtx.use(MemorySessionDataService)
        await expectNoRenderContext(officeCtx, events)
      } finally {
        await officeCtx.fiber.dispose()
      }
      const calls = events.filter(event => event.type === 'tool/call')
      expect(calls.filter(event => event.data.name === 'skill')).toEqual([])
      const answer = events.filter(event => event.type === 'assistant/message').at(-1)?.data.message.content
        .filter(block => block.type === 'text').map(block => block.text).join('')
      expect(answer?.trim()).toBe('391')
    },
  })
})

it.skipIf(!process.env.DEEPSEEK_API_KEY || !runtime)('exports PDF with document_convert and preserves the source', async () => {
  let original: Buffer | undefined
  await runLoaderSmoke({
    ...launch,
    label: 'Office PDF export', tempDirPrefix: 'dsh-office-export-',
    binArgs: ['--profile', 'headless', '--patch', join(repo, 'apps/cli/config/examples/native.patch.yml'),
      '--patch', 'office.patch.json', 'Convert input.docx to result.pdf, preserving input.docx. Do not change the document content. Respond briefly in English.'],
    async prepare(cwd) {
      await execa(python!, ['-c', "from docx import Document\nd=Document()\nd.add_paragraph('Quarterly revenue: 30')\nd.save('input.docx')"], { cwd })
      original = await readFile(join(cwd, 'input.docx'))
      await prepareOffice(cwd)
    },
    async inspect(cwd) {
      const events = await sessionEvents(cwd)
      const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data]
        : event.type === 'tool/ptc-dispatch' ? [{ name: event.data.name, arguments: JSON.stringify(event.data.arguments) }] : [])
      const skills = calls.filter(call => call.name === 'skill').map(call => (JSON.parse(call.arguments) as { name: string }).name)
      const office = officeCalls(events)
      const commands = calls.filter(call => call.name === 'bash' || call.name === 'pwsh')
        .map(call => (JSON.parse(call.arguments) as { command: string }).command).join('\n')
      const converted = convertedPdfFiles(events)
      const diagnostic = JSON.stringify({ calls: calls.map(call => call.name), skills, commands,
        office: office.map(call => ({ name: call.name, input: call.args.input, format: call.args.format })), converted })
      expect(office.some(call => call.name === 'document_convert' && call.args.format === 'pdf'), diagnostic).toBe(true)
      // The conversion reports the temporary output's byte count and that file is released when the conversation
      // ends, so a matching size is what ties result.pdf to document_convert. Extra steps such as pdfinfo, a format
      // skill, or a render of the result are model choices and do not change the deliverable.
      const delivered = await readFile(join(cwd, 'result.pdf'))
      expect(converted.some(conversion => conversion.bytes === delivered.length), diagnostic).toBe(true)
      expect(delivered.subarray(0, 5).toString(), diagnostic).toBe('%PDF-')
      expect(await readFile(join(cwd, 'input.docx'))).toEqual(original)
    },
  })
})
