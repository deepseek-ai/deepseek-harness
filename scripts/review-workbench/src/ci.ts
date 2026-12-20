/** Run one side of the workbench workflow. Generation and publication use separate checkouts. */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readTarget, checkReport } from './actions.ts'
import { commandFailed } from './process.ts'
import { publish } from './publish.ts'

async function main() {
  const { GITHUB_REPOSITORY, RUNNER_TEMP, GITHUB_STEP_SUMMARY } = process.env
  if (!GITHUB_REPOSITORY || !RUNNER_TEMP || !GITHUB_STEP_SUMMARY) throw new Error('Missing Actions environment.')
  const target = readTarget(GITHUB_REPOSITORY, readFileSync(join(RUNNER_TEMP, 'target.json'), 'utf8'))
  const file = join(RUNNER_TEMP, 'review-workbench.html')

  switch (process.argv[2]) {
    case 'generate': {
      const started = performance.now()
      const { Repository } = await import('./git.ts')
      const { compareRevisions } = await import('./report.ts')
      const { render } = await import('./html.ts')
      const repo = new Repository('.')
      if (repo.resolve('HEAD') !== target.pull.headRefOid) throw new Error('Generator checkout differs from PR head.')
      const report = compareRevisions(repo, target.pull, target.base)
      if (process.argv[3] === '--reviewers') {
        const { readReviewers, reviewerScopes } = await import('./reviewers.ts')
        const owners = readReviewers(join(RUNNER_TEMP, 'reviewers.json'))
        report.reviewers = reviewerScopes(report, owners)
      }
      const html = await render(target.selection, [report], true)
      const notices = checkReport(target, html)
      writeFileSync(file, html, { flag: 'wx', mode: 0o600 })
      const elapsed = Math.round(performance.now() - started)
      const summary = [
        '## Workbench generation',
        '',
        '| Changed files | HTML bytes | Generation time | Analysis notices |',
        '| ---: | ---: | ---: | ---: |',
        `| ${report.files.length} | ${Buffer.byteLength(html)} | ${elapsed} ms | ${notices} |`,
        '',
      ].join('\n')
      console.log(summary)
      appendFileSync(GITHUB_STEP_SUMMARY, summary)
      break
    }
    case 'publish': {
      const html = readFileSync(file, 'utf8')
      const limits = checkReport(target, html)
      const url = publish(target.selection, html, target.base)
      console.log(url)
      const label = limits ? 'Incomplete analysis' : 'Verified PR, diff totals and upload'
      const summary = '## ' + label + '\n\n[Review PR #' + String(target.pull.number) + '](' + url + ')\n\n'
      try {
        appendFileSync(GITHUB_STEP_SUMMARY, summary + target.pull.headRefOid + '\n')
      } catch (error) {
        console.error('Published, but could not write the run summary.', error)
        process.exitCode = 1
      }
      if (limits) throw new Error(`Published with ${limits} analysis notice(s). Inspect the report before relying on it.`)
      break
    }
    default:
      throw new Error('Choose generate or publish.')
  }
}

main().catch(commandFailed)
