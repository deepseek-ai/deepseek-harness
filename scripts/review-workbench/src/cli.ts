/** Resolve official PR metadata and write a single self-contained HTML review. */
import { parseArgs } from 'node:util'
import { resolve, dirname, basename, extname } from 'node:path'
import { mkdirSync, mkdtempSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { Repository } from './git.ts'
import { selectGitHub, validateSlug } from './github.ts'
import { buildReport } from './report.ts'
import { readReviewers, reviewerScopes } from './reviewers.ts'
import { render } from './html.ts'
import { checkReport } from './actions.ts'
import { commandFailed } from './process.ts'
import { publish } from './publish.ts'
import type { Selection } from './types.ts'

const usage = `review-workbench — offline pull request reviews

  pnpm review <PR> --repo PATH [--worktree PATH] [-o FILE]
  pnpm review <PR> --repo PATH --publish
  pnpm review <PR> --with-stack [--fetch]
  pnpm review --stack <NUMBER> --repo PATH [--fetch]
  pnpm review <PR> --repo PATH --base REF --head REF

  --repo PATH       Existing Git clone or bare repository (default current directory)
  --worktree PATH   Use this existing working tree of the same Git repository
  --github SLUG     GitHub owner/repo (default inferred from origin)
  --reviewers FILE  Read path and login pairs from a workbench reviewers.json
  --stack NUMBER    Look up a stack through its member PRs
  --publish         Upload this PR and verify its commit and exact HTML
  --single          Only the requested PR (default)
  --with-stack      Load and analyze all layers of this member PR’s stack
  --fetch           Fetch missing commits from origin without switching branches
  --base, --head    Compare local revisions without GitHub, using the PR as a label
  -o, --output      Write or replace a .html file (default review-N.html)
  -h, --help        Show this help
`

async function generate() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      repo: { type: 'string' },
      worktree: { type: 'string' },
      github: { type: 'string' },
      reviewers: { type: 'string' },
      stack: { type: 'string' },
      single: { type: 'boolean' },
      'with-stack': { type: 'boolean' },
      publish: { type: 'boolean' },
      fetch: { type: 'boolean' },
      base: { type: 'string' },
      head: { type: 'string' },
      output: { type: 'string', short: 'o' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (v.help) {
    console.log(usage)
    return
  }
  const stack = v.stack !== undefined
  const numberText = stack ? v.stack : positionals[0]
  if (
    positionals.length !== (stack ? 0 : 1) ||
    !numberText ||
    !/^[1-9]\d*$/.test(numberText) ||
    !Number.isSafeInteger(Number(numberText))
  )
    throw new Error('Supply one positive PR number or --stack NUMBER. See --help.')
  const id = Number(numberText)
  const expand = v['with-stack']
  if ((stack && (v.single || expand)) || (expand && v.single))
    throw new Error('Choose one of --stack, --with-stack and --single.')
  const local = v.base !== undefined || v.head !== undefined
  if (v.publish && (stack || local || expand))
    throw new Error('--publish requires one GitHub PR number. Omit --stack, --with-stack, --base and --head.')
  if (local && (!v.base || !v.head || stack || v.fetch || expand))
    throw new Error('Local mode requires a PR number, --base REF and --head REF. Omit --fetch, --stack and --with-stack.')
  const output = resolve(v.output ?? `review-${id}.html`)
  if (extname(output).toLowerCase() !== '.html') throw new Error('The output path must end in .html')
  const repo = new Repository(v.repo ?? '.', v.worktree)
  let selection: Selection
  if (v.base && v.head) {
    const base = repo.resolve(v.base),
      head = repo.resolve(v.head)
    selection = {
      initial: id,
      repository: v.github ? validateSlug(v.github) : '',
      layers: [
        {
          number: id,
          state: 'local',
          isDraft: false,
          title: repo.git('show', '-s', '--format=%s', head).trim(),
          baseRefName: v.base,
          headRefName: v.head,
          baseRefOid: base,
          headRefOid: head,
        },
      ],
    }
  } else {
    let origin: string | undefined
    if (v.fetch) {
      try {
        origin = repo.remote()
      } catch (cause) {
        throw new Error('For --fetch, configure a matching GitHub origin or omit --fetch.', { cause })
      }
    }
    const slug = validateSlug(v.github ?? origin ?? repo.remote())
    if (origin && origin.toLowerCase() !== slug.toLowerCase())
      throw new Error('For --fetch, the GitHub repository must match origin.')
    const mode = expand ? 'pr' : 'single'
    selection = selectGitHub(slug, id, stack ? 'stack' : mode)
  }
  const owners = v.reviewers === undefined ? undefined : readReviewers(v.reviewers)
  const reports = selection.layers.map((p) => {
    const report = buildReport(repo, p, v.fetch)
    if (owners) report.reviewers = reviewerScopes(report, owners)
    console.error(
      `#${p.number} · ${report.base.slice(0, 10)}…${p.headRefOid.slice(0, 10)} · ${report.files.length} files`,
    )
    for (const notice of report.notices) console.error(`  ${notice.scope}: ${notice.message}`)
    return report
  })
  const html = await render(selection, reports, v.publish)
  mkdirSync(dirname(output), { recursive: true })
  const staging = mkdtempSync(resolve(dirname(output), '.' + basename(output) + '-'))
  const tmp = resolve(staging, 'report.html')
  try {
    writeFileSync(tmp, html, { flag: 'wx', mode: 0o600 })
    renameSync(tmp, output)
  } finally {
    try {
      rmSync(staging, { recursive: true, force: true })
    } catch (error) {
      console.error('Failed to clean up the temporary report directory', error)
    }
  }
  console.log(output)
  if (v.publish) {
    const report = reports[0]
    if (!report) throw new Error('Missing PR comparison.')
    const limits = checkReport({ selection, pull: report.pull, base: report.base }, html)
    console.log(publish(selection, html, report.base))
    if (limits) throw new Error(`Published with ${limits} analysis notice(s). Inspect the report before retrying.`)
  }
}

generate().catch(commandFailed)
