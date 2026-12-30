/** Check local HTML without a server, GitHub, repository-specific fixtures or screenshots in Git. */
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { chromium, type Browser, type Locator } from 'playwright'
import { fixture, withReviewers } from './fixture.ts'
import { retrySnapshot } from './snapshot.ts'
import { Repository } from '../src/git.ts'
import { render } from '../src/html.ts'
import { buildReport } from '../src/report.ts'
import type { Report } from '../src/types.ts'

function paths(files: Locator) {
  return files.evaluateAll(rows => rows.map(row => row.getAttribute('title')).sort())
}

async function currentFile(tree: Locator, name: string) {
  await tree.locator(`a[aria-current="location"][title$="/${name}"]`).waitFor()
}

const sample = fixture()
const artwork = 'packages/a/b/icon.svg'
const supplied = process.argv.slice(2)
const output = process.env.REVIEW_SCREENSHOTS
let browser: Browser | undefined
try {
  if (output) mkdirSync(output, { recursive: true })
  browser = await chromium.launch({ headless: true })
  const tab = await browser.newPage()
  const errors: string[] = []
  tab.on('pageerror', e => errors.push(e.message))
  tab.on('request', (r) => {
    if (/^https?:/.test(r.url())) errors.push('Unexpected request ' + r.url())
  })
  if (!supplied.length) {
    // Give both analysis pages a second file without committing the fixture's dirty request.ts.
    const entry = 'packages/a/b/src/index.ts'
    const test = 'packages/a/b/tests/second.spec.ts'
    const dictionary = 'packages/a/b/locale/en.json'
    sample.add(entry, "export type * from './request.ts'\nexport type Status = 'new'\n")
    sample.add(test, "test('second behavior', () => {})\n")
    sample.add(dictionary, '{"title":"Example"}\n')
    sample.add(artwork, [
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" id="fixture-art">',
      '<script>window.unexpected = true</script>',
      '<image href="https://example.invalid/asset.png"/>',
      '<circle cx="32" cy="32" r="16" fill="blue"/>',
      '</svg>',
    ].join('\n'))
    sample.git('add', entry, test, dictionary, artwork)
    sample.git('commit', '-qm', 'More source files')
    execFileSync(process.execPath, [
      fileURLToPath(new URL('../src/cli.ts', import.meta.url)),
      '123',
      '--repo',
      sample.dir,
      '--base',
      sample.base,
      '--head',
      sample.git('rev-parse', 'HEAD'),
      '-o',
      sample.html,
    ])
  }
  let checked = 0
  for (const file of supplied.length ? supplied : [sample.html]) {
    await tab.goto(pathToFileURL(resolve(file)).href)
    await tab.waitForSelector('main h1')
    const payload = JSON.parse(
      (await tab.locator('#payload').textContent()) || '{}',
    ) as { reports: Report[]; initial: number; repository: string }
    assert(payload.reports.length > 0)
    assert.equal(await tab.evaluate(() => 'unexpected' in window), false)
    const views = await tab
      .locator('aside nav a')
      .evaluateAll(xs => xs.map(a => a.getAttribute('href')?.split('/')[1] ?? ''))
    for (const report of payload.reports) {
      const pr = report.pull.number
      for (const width of [1440, 390]) {
        await tab.setViewportSize({ width, height: width === 1440 ? 940 : 844 })
        for (const v of views) {
          await tab.evaluate(
            (hash) => {
              location.hash = hash
            },
            String(pr) + '/' + v,
          )
          await tab.waitForFunction(
            ([n, view]) =>
              document.title.includes('#' + String(n) + ' ·') &&
              !!document.querySelector('aside nav .selected[href="#' + String(n) + '/' + String(view) + '"]'),
            [pr, v],
          )
          const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth)
          assert(overflow <= 1, `${pr} ${v} at ${width}px overflowed by ${overflow}px`)
          const files = tab.locator('.tree-file')
          if (await files.count()) {
            const displayed = tab.locator('.entry > .patch > .filetop .path, .entry > .panel > .panelhead .path')
            const order = await files.evaluateAll(links => links.map(a => a.getAttribute('title')))
            assert.deepEqual(await displayed.allTextContents(), order, v + ' follows the tree')
            const expand = tab.locator('#show-copies')
            if (await expand.count()) {
              assert(await displayed.filter({ visible: true }).count() < order.length)
              await expand.check()
            }
            assert.equal(await displayed.filter({ visible: true }).count(), order.length)
          }
          if (output) await tab.screenshot({ path: join(output, `${pr}-${v}-${width}.png`) })
          checked++
        }
      }
    }
    if (!supplied.length) {
      assert.equal(await tab.getByRole('combobox', { name: 'Reviewer' }).count(), 0)
      await tab.setViewportSize({ width: 1280, height: 800 })
      await tab.locator('aside [href="#123/all"]').click()
      const tree = tab.locator('.file-tree')
      const folder = tree.locator('summary[title="packages/a/b"]')
      const alpha = tree.locator('a[title="packages/a/b/src/alpha.ts"]')
      await folder.waitFor()
      const generated = tab.locator('aside a[href="#123/generated"]')
      const emptyToggle = tab.getByLabel('Show empty groups')
      assert.equal(await generated.isVisible(), false)
      await emptyToggle.check()
      assert.equal(await generated.isVisible(), true)
      await emptyToggle.uncheck()
      const betaPatch = tab.locator('.patch:has(.filetop:has-text("beta.ts"))')
      assert.equal(await betaPatch.isVisible(), false)
      await tab.getByLabel('Show 1 duplicate patch').check()
      assert(await betaPatch.isVisible())
      assert.equal(await folder.locator('.tree-name').textContent(), 'packages/a/b')
      assert.equal(await tree.locator('.tree-file').count(), payload.reports[0]?.files.length)
      await folder.press('Enter')
      assert.equal(await alpha.isVisible(), false)
      await folder.press('Space')
      await alpha.waitFor()
      await tree.locator('summary[title="docs"]').click()
      const first = await tab.locator('.patch').first().elementHandle()
      assert(first)
      await alpha.click()
      await currentFile(tree, 'alpha.ts')
      assert(await first.evaluate(element => element.isConnected))
      assert(await tab.locator('.patch .filetop:has-text("alpha.ts")').evaluate(el =>
        Math.abs(el.getBoundingClientRect().top - (document.querySelector('header')?.offsetHeight ?? 0) - 10) < 2))
      assert.equal(await tree.locator('details[data-path="docs"]').getAttribute('open'), null)
      await tab.locator('.patch:has(.filetop:has-text("beta.ts"))').evaluate((el) => { el.scrollIntoView() })
      await currentFile(tree, 'beta.ts')
      await alpha.press('Enter')
      await currentFile(tree, 'alpha.ts')
      await tree.getByRole('button', { name: 'Collapse all folders' }).click()
      assert.equal(await tree.locator('details[open]').count(), 0)
      await tree.getByRole('button', { name: 'Expand all folders' }).click()
      await alpha.waitFor()
      for (const [group, path] of [['locale', 'packages/a/b/locale/en.json'], ['media', 'packages/a/b/icon.svg']] as const) {
        await tab.locator(`aside [href="#123/${group}"]`).click()
        await tab.locator(`[data-view="#123/${group}"]`).waitFor()
        assert.deepEqual(await paths(tree.locator('.tree-file')), [path])
        assert.deepEqual(await tab.locator('.filetop .path').allTextContents(), [path])
      }
      const preview = tab.locator('.svg-comparison svg')
      await preview.scrollIntoViewIfNeeded()
      assert(await preview.evaluate(image => (image as SVGSVGElement).getBBox().width > 0))
      assert.equal(await tab.locator('#fixture-art').count(), 0)
      assert.equal(await tab.locator('.patch .line:visible').count(), 0)
      await tab.getByText('SVG source diff', { exact: true }).click()
      await tab.locator('.patch .line:visible').first().waitFor()
      const imageIndex = payload.reports[0]?.files.findIndex(f => f.path === artwork)
      assert(imageIndex !== undefined && imageIndex >= 0)
      await tab.evaluate((index) => { location.hash = '#123/file/' + String(index) + '/h4' }, imageIndex)
      await tab.locator('.sought:visible').waitFor()
      assert.match(await tab.locator('.sought').innerText(), /circle/)
      assert.equal(await tab.evaluate(() => 'unexpected' in window), false)
      await tab.locator('aside [href="#123/code"]').click()
      const compact = tab.locator('[data-view="#123/code"] summary[title="packages/a/b/src"]')
      await compact.waitFor()
      assert.equal(await compact.locator('.tree-name').textContent(), 'packages/a/b/src')
      assert.equal(await tree.locator('.tree-file').count(), 4)
      await tree.locator('a[title="packages/a/b/src/beta.ts"]').click()
      await currentFile(tree, 'beta.ts')
      assert(await betaPatch.isVisible())
      await tab.locator('#show-copies').uncheck()
      assert.equal(await betaPatch.isVisible(), false)
      await tree.locator('.tree-file.current .delta').waitFor()
      await tab.locator('aside [href="#123/titles"]').click()
      await tab.locator('[data-view="#123/titles"] summary[title="packages/a/b/tests"]').waitFor()
      assert.equal(await tree.locator('.tree-file.current small').innerText(), '2')
      assert.equal(await tab.locator('.case').count(), 3)
      await tab.locator('aside [href="#123/api"]').click()
      await tab.locator('aside nav[aria-label="Interfaces"] a[aria-current="page"]').waitFor()
      await tree.locator('summary[title="packages/a/b/src"]').waitFor()
      assert.equal(await tab.locator('.decl').count(), 3)
      assert.equal(await tab.locator('main h2').first().evaluate(e => document.activeElement === e), true)
      const picker = tab.getByRole('dialog', { name: 'Find a file' })
      await tab.getByRole('button', { name: 'Find a file' }).click()
      await picker.waitFor()
      await tab.mouse.click(2, 2)
      await picker.waitFor({ state: 'hidden' })
      const removed = tab.locator('.decl').filter({ hasText: 'Request.origin' })
      assert.deepEqual(await removed.locator('.signature-line.remove').allTextContents(), ["origin?: 'side'"])
      assert.equal(await removed.locator('.signature-line.add, .signature mark').count(), 0)
      await removed.locator('.diff-links a').click()
      await tab.waitForSelector('.line.remove.sought')
      assert.match(await tab.locator('.sought').innerText(), /origin/)
      assert.equal(await tree.locator('.current').getAttribute('title'), 'packages/a/b/src/request.ts')
      await tab.getByText('Back to API').click()
      await removed.waitFor()
      await currentFile(tree, 'request.ts')
      assert(await removed.evaluate(el => el === document.activeElement))
      const added = tab.locator('.decl').filter({ hasText: 'Request.title' })
      assert.deepEqual(await added.locator('.signature-line.add').allTextContents(), ['title?: string'])
      assert.equal(await added.locator('.signature-line.remove, .signature mark').count(), 0)
      await added.locator('.diff-links a').click()
      await tab.waitForSelector('.line.add.sought')
      assert.match(await tab.locator('.sought').innerText(), /title/)
      await tab.locator('aside [href="#123/dependencies"]').click()
      await tab.locator('.entry .panelhead:has-text("right")').waitFor()
      assert.equal(await tab.locator('.entry .panelhead').count(), 2)
      await tab.locator('aside [href="#123/repeat"]').click()
      await tab.locator('aside [href="#123/repeat"].selected').waitFor()
      assert.equal(await tab.locator('.entry .patch').count(), 2)
      await tab.locator('aside [href="#123/replace"]').click()
      await tab.waitForSelector('.match mark')
      assert.equal(await tab.locator('.match').count(), 8)
      await tab.locator('.rail .item').last().click()
      await tab.locator('.rail .item.current:last-child').waitFor()
      assert.equal(await tab.locator('.match mark').first().textContent(), 'ctx.fs')
      await tab.locator('.context a').first().click()
      await tab.waitForSelector('.sought')
      await tab.keyboard.press('/')
      await tab.locator('#picker input').fill('test file.md')
      await tab.keyboard.press('Enter')
      await currentFile(tree, 'test file.md')
      assert.equal(await tab.evaluate(() => 'unexpected' in window), false)
      const [report] = payload.reports
      assert(report)
      const selection = { repository: payload.repository, initial: payload.initial, layers: [report.pull] }
      const embedded = await render(selection, [withReviewers(report)], true)
      const alice = ['packages/a/b/src/alpha.ts', 'packages/a/b/src/request.ts']
      const bob = ['docs/renamed.md', 'packages/a/b/src/beta.ts', 'packages/a/b/src/request.ts']
      const all = report.files.map(file => file.path).sort()
      const unassigned = all.filter(file => !alice.includes(file) && !bob.includes(file))
      // Exercise the same in-frame fragment navigation in an isolated document.
      await tab.setContent('<iframe sandbox="allow-scripts" style="width:380px;height:640px"></iframe>')
      await tab.locator('iframe').evaluate((element, html) => {
        ;(element as HTMLIFrameElement).srcdoc = html
      }, embedded)
      const frame = tab.frameLocator('iframe')
      await frame.locator('aside [href="#123/api"]').click()
      await frame.locator('.diff-links a').first().click()
      await frame.locator('.sought').waitFor()
      await frame.getByText('Back to API').click()
      await frame.locator('.decl').first().waitFor()
      const reviewer = frame.getByRole('combobox', { name: 'Reviewer' })
      const scopedFiles = frame.locator('.file-tree .tree-file')
      await reviewer.selectOption('@alice')
      await frame.locator('.file-tree [title="packages/a/b/src/alpha.ts"]').waitFor()
      assert.deepEqual(await paths(scopedFiles), alice)
      const patches = frame.locator('.filetop .path')
      assert.deepEqual(await patches.allTextContents(), alice)
      const overflow = await frame.locator('html').evaluate(root => root.scrollWidth - innerWidth)
      assert(overflow <= 1, `Reviewer view at 380px overflowed by ${overflow}px`)
      await frame.getByRole('button', { name: 'Find a file' }).click()
      const matches = frame.locator('#matches .fileRow')
      assert.deepEqual(await matches.locator('.path').allTextContents(), alice)
      await matches.filter({ hasText: 'request.ts' }).click()
      await currentFile(frame.locator('.file-tree'), 'request.ts')
      assert.equal(await frame.getByRole('link', { name: /Next/ }).count(), 0)
      await frame.getByRole('link', { name: /Previous/ }).click()
      await currentFile(frame.locator('.file-tree'), 'alpha.ts')
      assert.deepEqual(await patches.allTextContents(), alice)
      assert.equal(await reviewer.inputValue(), '@alice')
      await reviewer.selectOption('@bob')
      await frame.locator('.file-tree [title="docs/renamed.md"]').waitFor()
      assert.deepEqual(await paths(scopedFiles), bob)
      await frame.locator('aside [href^="#123/code"]').click()
      await frame.locator('aside [href^="#123/code"][aria-current="page"]').waitFor()
      assert.deepEqual(await paths(scopedFiles), bob.filter(file => file.endsWith('.ts')))
      assert.deepEqual(await patches.allTextContents(), bob.filter(file => file.endsWith('.ts')))
      await reviewer.selectOption('unassigned')
      await frame.locator('.file-tree [title="docs/test file.md"]').waitFor()
      assert.deepEqual(await paths(scopedFiles), unassigned)
      await reviewer.selectOption('')
      await frame.locator('.file-tree [title="docs/renamed.md"]').waitFor()
      assert.deepEqual(await paths(scopedFiles), all)
      const inventory = 'docs/persistence-schema.json'
      const api = 'packages/a/b/src/index.ts'
      const mode = (name: string) => `mode: '${name}<${'x'.repeat(80)}>'`
      function revision(added: boolean) {
        sample.add(inventory, retrySnapshot(added))
        const method = `open(path: string, ${mode(added ? 'write' : 'read')}, signal: AbortSignal): Promise<Response>`
        sample.add(api, `export interface Reader {\n${added ? '  /** Open a file. */\n' : ''}  ${method}\n}\n`)
        sample.git('add', inventory, api)
        sample.git('commit', '-qm', 'Record schema and API')
        return sample.git('rev-parse', 'HEAD')
      }
      const base = revision(false)
      const head = revision(true)
      const schema = buildReport(new Repository(sample.dir), { ...report.pull, baseRefOid: base, headRefOid: head })
      assert.deepEqual(schema.notices, [])
      const changes = await render(selection, [schema], true)
      await tab.goto('about:blank')
      await tab.setContent(changes)
      assert.equal(await tab.locator('.object-card').count(), 2)
      assert.equal(await tab.locator('.property-line.add').count(), 3)
      assert.match(await tab.locator('.property-line.context').innerText(), /id\?: string/)
      const event = tab.locator('.event-row')
      await event.locator('summary').first().press('Enter')
      assert.equal(await event.locator('.event-path:visible').count(), 3)
      await tab.getByText('Inventory diff', { exact: false }).click()
      await tab.locator('.sought').waitFor()
      await tab.getByText('Back to Persistence').click()
      await event.waitFor()
      // GitHub Preview can display markup without executing the interactive reader.
      const plain = await browser.newPage({ javaScriptEnabled: false })
      await plain.setContent(changes)
      assert.equal(await plain.locator('.property-line.add:visible').count(), 3)
      await plain.locator('.event-name').click()
      assert.match(await plain.locator('.event-body').innerText(), /always/)
      await tab.locator('aside [href="#123/api"]').click()
      await plain.locator('label[for="tab-api"]').click()
      for (const page of [tab, plain]) {
        const viewport = page.viewportSize()
        await page.setViewportSize({ width: 390, height: 844 })
        const signature = page.locator('.decl .signature')
        await signature.waitFor()
        const rows = signature.locator('.signature-line')
        assert.deepEqual(await rows.evaluateAll(lines => lines.map(line => [
          getComputedStyle(line, '::before').content.match(/[−+]/u)?.[0] ?? '', line.textContent,
        ])), [
          ['', 'open('], ['', '  path: string,'],
          ['−', `  ${mode('read')},`], ['+', `  ${mode('write')},`],
          ['', '  signal: AbortSignal,'], ['', '): Promise<Response>'],
        ])
        assert.deepEqual(await signature.locator('mark').allTextContents(), ['read', 'write'])
        assert(await rows.evaluateAll(lines => lines.every(line => line.scrollWidth <= line.clientWidth + 1)))
        assert(await signature.evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1))
        if (viewport) await page.setViewportSize(viewport)
      }
      for (const [label, side, value] of [['Base L2', 'remove', 'read'], ['Head L3', 'add', 'write']] as const) {
        await tab.getByRole('link', { name: label }).click()
        assert((await tab.locator(`.line.${side}.sought code`).innerText()).includes(mode(value)))
        await tab.getByText('Back to API').click()
      }
      await plain.getByText('View context · L3').click()
      assert((await plain.locator('.page-api .line.add.sought code').innerText()).includes(mode('write')))
      await plain.setContent(embedded)
      assert.equal(embedded.includes('.embedded:has('), false)
      await plain.locator('label[for="tab-locale"]').click()
      assert.match(await plain.locator('.page-locale').innerText(), /en\.json/)
      await plain.locator('label[for="tab-media"]').click()
      assert.match(await plain.locator('.page-media').innerText(), /icon\.svg/)
      const staticPreview = plain.locator('.page-media svg[role="img"]')
      assert(await staticPreview.evaluate(image => (image as SVGSVGElement).getBBox().width > 0))
      assert.equal(await plain.locator('.page-media pre:visible').count(), 0)
      assert.equal(await plain.locator('#fixture-art').count(), 0)
      await plain.locator('label[for="tab-api"]').click()
      const branch = plain.locator('.page-api summary[title="packages/a/b/src"]')
      await branch.click()
      assert.equal(await plain.locator('.page-api .decl').first().isVisible(), false)
      await branch.click()
      await plain.locator('.decl summary').first().click()
      await plain.locator('.line.sought').first().waitFor()
      await plain.locator('label[for="tab-titles"]').click()
      assert.match(await plain.locator('.page-titles').innerText(), /new behavior/)
      assert.match(await plain.locator('.page-titles').innerText(), /second behavior/)
      const previewFiles = plain.locator('.preview-tree .tree-name[title]:visible')
      await plain.locator('label[for="tab-repeat"]').click()
      assert.equal(await previewFiles.count(), 1)
      await plain.locator('.page-repeat').getByText('Show 1 duplicate patch').click()
      assert.equal(await previewFiles.count(), 2)
      assert.equal(await plain.locator('.page-repeat .after:visible').count(), 2)
      await plain.locator('label[for="reviewer-1"]').click()
      assert.deepEqual(await paths(previewFiles), alice)
      assert.match(await plain.locator('.page-code').innerText(), /fs.read/)
      assert.match(await plain.locator('.page-code').innerText(), /title\?: string/)
      await plain.locator('label[for="reviewer-2"]').click()
      assert.deepEqual(await paths(previewFiles), bob)
      assert.equal(await plain.locator('#preview-copies').isVisible(), false)
      await plain.locator('label[for="reviewer-unassigned"]').click()
      assert.deepEqual(await paths(previewFiles), unassigned)
      const empty = await render(selection, [{ ...report, reviewers: [] }], true)
      await plain.setContent(empty)
      await plain.locator('label[for="reviewer-unassigned"]').click()
      assert.equal(await previewFiles.count(), all.length - 1)
      await plain.locator('#preview-copies').check()
      assert.deepEqual(await paths(previewFiles), all)
      await plain.setContent(await render(selection, [report], true))
      await plain.locator('label[for="tab-all"]').click()
      assert.equal(await previewFiles.count(), all.length - 1)
      await plain.locator('#preview-copies').check()
      assert.deepEqual(await paths(previewFiles), all)
      await plain.close()
      await tab.goto('about:blank')
      await tab.setContent(empty)
      await tab.getByRole('combobox', { name: 'Reviewer' }).selectOption('unassigned')
      await tab.locator('.file-tree [title="docs/renamed.md"]').waitFor()
      assert.deepEqual(await paths(tab.locator('.file-tree .tree-file')), all)
    }
  }
  assert.deepEqual(errors, [])
  console.log(`Checked ${checked} browser states.`)
} finally {
  try {
    await browser?.close()
  } finally {
    sample.dispose()
  }
}
