/** Check local HTML without a server, GitHub, repository-specific fixtures or screenshots in Git. */
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { chromium, type Browser, type Locator } from 'playwright'
import { fixture, withReviewers } from './fixture.ts'
import { render } from '../src/html.ts'
import type { Report } from '../src/types.ts'

function paths(files: Locator) {
  return files.evaluateAll(rows => rows.map(row => row.getAttribute('title')).sort())
}

const sample = fixture()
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
  if (!supplied.length)
    execFileSync(process.execPath, [
      fileURLToPath(new URL('../src/cli.ts', import.meta.url)),
      '123',
      '--repo',
      sample.dir,
      '--base',
      sample.base,
      '--head',
      sample.head,
      '-o',
      sample.html,
    ])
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
      assert.equal(await folder.locator('.tree-name').textContent(), 'packages/a/b')
      assert.equal(await tree.locator('.tree-file').count(), payload.reports[0]?.files.length)
      await folder.press('Enter')
      assert.equal(await alpha.isVisible(), false)
      await folder.press('Space')
      await alpha.waitFor()
      await tree.locator('summary[title="docs"]').click()
      await alpha.click()
      await tab.locator('article.patch .filetop:has-text("alpha.ts")').waitFor()
      assert.equal(await alpha.getAttribute('aria-current'), 'page')
      assert.equal(await tree.locator('details[data-path="docs"]').getAttribute('open'), null)
      await tree.getByRole('button', { name: 'Collapse all folders' }).click()
      assert.equal(await tree.locator('details[open]').count(), 0)
      await tree.getByRole('button', { name: 'Expand all folders' }).click()
      await alpha.waitFor()
      await tab.locator('aside [href="#123/code"]').click()
      const compact = tab.locator('[data-view="#123/code"] summary[title="packages/a/b/src"]')
      await compact.waitFor()
      assert.equal(await compact.locator('.tree-name').textContent(), 'packages/a/b/src')
      assert.equal(await tree.locator('.tree-file').count(), 3)
      await tree.locator('a[title="packages/a/b/src/beta.ts"]').click()
      await tab.locator('article.patch .filetop:has-text("beta.ts")').waitFor()
      await tree.locator('.tree-file.current .delta').waitFor()
      await tab.locator('aside [href="#123/titles"]').click()
      await tab.locator('[data-view="#123/titles"] summary[title="packages/a/b/tests"]').waitFor()
      assert.equal(await tree.locator('.tree-file.current small').innerText(), '2')
      await tab.locator('aside [href="#123/api"]').click()
      await tab.locator('aside nav[aria-label="Interfaces"] a[aria-current="page"]').waitFor()
      await tree.locator('summary[title="packages/a/b/src"]').waitFor()
      assert.equal(await tree.locator('.tree-file.current small').innerText(), '2')
      assert.equal(await tab.locator('main h2').first().evaluate(e => document.activeElement === e), true)
      const picker = tab.getByRole('dialog', { name: 'Find a file' })
      await tab.getByRole('button', { name: 'Find a file' }).click()
      await picker.waitFor()
      await tab.mouse.click(2, 2)
      await picker.waitFor({ state: 'hidden' })
      const removed = tab.locator('.decl').filter({ hasText: 'Request.origin' })
      await removed.locator('.diff-links a').click()
      await tab.waitForSelector('.line.remove.sought')
      assert.match(await tab.locator('.sought').innerText(), /origin/)
      await tab.getByText('Back to API').click()
      await removed.waitFor()
      const added = tab.locator('.decl').filter({ hasText: 'Request.title' })
      await added.locator('.diff-links a').click()
      await tab.waitForSelector('.line.add.sought')
      assert.match(await tab.locator('.sought').innerText(), /title/)
      await tab.locator('aside [href="#123/replace"]').click()
      await tab.waitForSelector('.match mark')
      assert.equal(await tab.locator('.match mark').first().textContent(), 'ctx.fs')
      await tab.locator('.context a').first().click()
      await tab.waitForSelector('.sought')
      await tab.keyboard.press('/')
      await tab.locator('#picker input').fill('test file.md')
      await tab.keyboard.press('Enter')
      await tab.waitForSelector('article.patch .filetop:has-text("test file.md")')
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
      const overflow = await frame.locator('html').evaluate(root => root.scrollWidth - innerWidth)
      assert(overflow <= 1, `Reviewer view at 380px overflowed by ${overflow}px`)
      await frame.getByRole('button', { name: 'Find a file' }).click()
      const matches = frame.locator('#matches .fileRow')
      assert.deepEqual(await matches.locator('.path').allTextContents(), alice)
      await matches.filter({ hasText: 'request.ts' }).click()
      await frame.locator('article.patch .filetop:has-text("request.ts")').waitFor()
      assert.equal(await frame.getByRole('link', { name: /Next/ }).count(), 0)
      await frame.getByRole('link', { name: /Previous/ }).click()
      await frame.locator('article.patch .filetop:has-text("alpha.ts")').waitFor()
      assert.equal(await reviewer.inputValue(), '@alice')
      await reviewer.selectOption('@bob')
      await frame.locator('.file-tree [title="docs/renamed.md"]').waitFor()
      assert.deepEqual(await paths(scopedFiles), bob)
      await frame.locator('aside [href^="#123/code"]').click()
      await frame.locator('aside [href^="#123/code"][aria-current="page"]').waitFor()
      assert.deepEqual(await paths(scopedFiles), bob.filter(file => file.endsWith('.ts')))
      await reviewer.selectOption('unassigned')
      await frame.locator('.file-tree [title="docs/test file.md"]').waitFor()
      assert.deepEqual(await paths(scopedFiles), unassigned)
      await reviewer.selectOption('')
      await frame.locator('.file-tree [title="docs/renamed.md"]').waitFor()
      assert.deepEqual(await paths(scopedFiles), all)
      // GitHub Preview can display markup without executing the interactive reader.
      const plain = await browser.newPage({ javaScriptEnabled: false })
      await plain.setContent(embedded)
      assert.equal(embedded.includes('.embedded:has('), false)
      await plain.locator('label[for="tab-api"]').click()
      const branch = plain.locator('.page-api summary[title="packages/a/b/src"]')
      await branch.click()
      assert.equal(await plain.locator('.page-api .decl').first().isVisible(), false)
      await branch.click()
      await plain.locator('.decl summary').first().click()
      await plain.locator('.line.sought').first().waitFor()
      await plain.locator('label[for="tab-titles"]').click()
      await plain.locator('.page-titles .tree-children > details:not(.tree-folder) > summary').first().click()
      assert.match(await plain.locator('.page-titles').innerText(), /new behavior/)
      const previewFiles = plain.locator('.preview-tree .tree-name[title]:visible')
      await plain.locator('label[for="reviewer-1"]').click()
      assert.deepEqual(await paths(previewFiles), alice)
      await plain.locator('.page-code .tree-name[title="packages/a/b/src/request.ts"]').click()
      assert.match(await plain.locator('.page-code').innerText(), /title\?: string/)
      await plain.locator('label[for="reviewer-2"]').click()
      assert.deepEqual(await paths(previewFiles), bob)
      await plain.locator('label[for="reviewer-unassigned"]').click()
      assert.deepEqual(await paths(previewFiles), unassigned)
      const empty = await render(selection, [{ ...report, reviewers: [] }], true)
      await plain.setContent(empty)
      await plain.locator('label[for="reviewer-unassigned"]').click()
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
