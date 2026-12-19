/** Resolve official PR metadata and write a single self-contained HTML review. */
import { parseArgs } from 'node:util'
import { resolve, dirname, basename, extname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { Repository } from './git.ts'
import { selectGitHub, validateSlug } from './github.ts'
import { buildReport } from './report.ts'
import { render } from './html.ts'
import { publish } from './publish.ts'
import type { Selection } from './types.ts'

const usage = `review-workbench — offline pull request reviews

  pnpm review <PR> --repo PATH [--worktree PATH] [-o FILE]
  pnpm review <PR> --repo PATH --publish
  pnpm review --stack <NUMBER> --repo PATH [--fetch]
  pnpm review <PR> --repo PATH --base REF --head REF

  --repo PATH       Existing Git clone or bare repository (default current directory)
  --worktree PATH   Use this existing working tree of the same Git repository
  --github SLUG     GitHub owner/repo (default inferred from origin)
  --stack NUMBER    Look up a stack through its member PRs
  --publish         Publish this PR alone as a verified, head-pinned HTML artifact
  --single          Only the requested PR, even when it is stacked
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
      stack: { type: 'string' },
      single: { type: 'boolean' },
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
  if (stack && v.single) throw new Error('Choose --single or --stack, not both.')
  const local = v.base !== undefined || v.head !== undefined
  if (v.publish && (stack || local))
    throw new Error('--publish requires one GitHub PR number. Omit --stack, --base and --head.')
  if (local && (!v.base || !v.head || stack || v.fetch))
    throw new Error('Local mode requires a PR number, --base REF and --head REF. Omit --fetch and --stack.')
  const output = resolve(v.output ?? `review-${id}.html`)
  if (extname(output).toLowerCase() !== '.html') throw new Error('The output path must end in .html')
  const repo = new Repository(v.repo ?? '.', v.worktree)
  const slug = validateSlug(v.github ?? repo.remote())
  if (v.fetch && repo.remote().toLowerCase() !== slug.toLowerCase())
    throw new Error('For --fetch the GitHub repository must match origin.')
  let selection: Selection
  if (v.base && v.head) {
    const base = repo.resolve(v.base),
      head = repo.resolve(v.head)
    selection = {
      initial: id,
      repository: slug,
      layers: [
        {
          number: id,
          state: 'LOCAL',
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
    const mode = v.single || v.publish ? 'single' : 'pr'
    selection = selectGitHub(slug, id, stack ? 'stack' : mode)
  }
  const reports = selection.layers.map((p) => {
    const report = buildReport(repo, p, v.fetch)
    console.error(
      `#${p.number} · ${report.base.slice(0, 10)}…${p.headRefOid.slice(0, 10)} · ${report.files.length} files`,
    )
    for (const notice of report.notices) console.error(`  ${notice.scope}: ${notice.message}`)
    return report
  })
  const html = await render(selection, reports, v.publish)
  mkdirSync(dirname(output), { recursive: true })
  const tmp = resolve(dirname(output), '.' + basename(output) + '.' + randomUUID() + '.tmp')
  writeFileSync(tmp, html, { flag: 'wx', mode: 0o600 })
  try {
    renameSync(tmp, output)
  } catch (error) {
    unlinkSync(tmp)
    throw error
  }
  console.log(output)
  if (v.publish) {
    if (reports.some(r => r.notices.some(n => n.scope === 'Git')))
      throw new Error('Diff totals disagree with GitHub. The report was saved locally only.')
    console.log(publish(selection, html))
  }
}

try {
  await generate()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  if (error instanceof Error && 'stderr' in error && Buffer.isBuffer(error.stderr))
    console.error(error.stderr.toString().trim())
  process.exitCode = 1
}
