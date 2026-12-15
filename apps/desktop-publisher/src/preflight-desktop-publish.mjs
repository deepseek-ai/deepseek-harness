/** Reject identifiable debugging artifacts before installing publication dependencies. */
import { execFileSync } from 'node:child_process'
import { appendFile, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { desktopPublishQualificationError } from './desktop-publish-qualification.mjs'

function selectedFlag(value, name) {
  if (value === undefined) return false
  if (value === true || value === 'true') return true
  if (value === false || value === 'false') return false
  throw new Error(`desktop publish: ${name} must be a boolean workflow input`)
}

/**
 * Pin the requested attempt and reject invalid dispatch choices or debugging artifacts.
 * Artifact names only reject; local inventory and signature verification still authorize publication.
 * @param {string} repository GitHub repository.
 * @param {{ package_run_id: string, package_run_attempt?: string, publish_stable?: boolean | string, publish_develop?: boolean | string, publish_nightly?: boolean | string, rollout_stable?: boolean | string, rollout_develop?: boolean | string, rollout_nightly?: boolean | string, rollout_percentage?: string, upload_website?: boolean | string }} inputs Dispatch inputs.
 * @param {(path: string, paginate?: boolean) => unknown} api Parsed GitHub JSON; validated here without dependencies.
 * @returns {string} Exact attempt for subsequent routing.
 */
export function preflightDesktopPublish(repository, inputs, api) {
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository) || !/^[1-9]\d*$/u.test(inputs.package_run_id)
    || (inputs.package_run_attempt && !/^[1-9]\d*$/u.test(inputs.package_run_attempt))) {
    throw new Error('desktop publish: repository, package_run_id and package_run_attempt must identify a valid packaging attempt')
  }
  const uploadWebsite = selectedFlag(inputs.upload_website, 'upload_website')
  if ('publish_stable' in inputs || 'publish_develop' in inputs || 'publish_nightly' in inputs) {
    const publishStable = selectedFlag(inputs.publish_stable, 'publish_stable')
    const publishDevelop = selectedFlag(inputs.publish_develop, 'publish_develop')
    const publishNightly = selectedFlag(inputs.publish_nightly, 'publish_nightly')
    if (!publishStable && !publishDevelop && !publishNightly && !uploadWebsite) {
      throw new Error('desktop publish: select publish_stable, publish_develop, publish_nightly, or upload_website')
    }
  }
  if ('rollout_stable' in inputs || 'rollout_develop' in inputs || 'rollout_nightly' in inputs) {
    const rolloutStable = selectedFlag(inputs.rollout_stable, 'rollout_stable')
    const rolloutDevelop = selectedFlag(inputs.rollout_develop, 'rollout_develop')
    const rolloutNightly = selectedFlag(inputs.rollout_nightly, 'rollout_nightly')
    const percentage = typeof inputs.rollout_percentage === 'string' ? inputs.rollout_percentage.trim() : ''
    if (!rolloutStable && !rolloutDevelop && !rolloutNightly && !uploadWebsite) {
      throw new Error('desktop rollout: select rollout_stable, rollout_develop, rollout_nightly, or upload_website')
    }
    if ((rolloutStable || rolloutDevelop || rolloutNightly) && percentage === '') {
      throw new Error('desktop rollout: rollout_percentage is required when rollout channels are selected')
    }
    if (!rolloutStable && !rolloutDevelop && !rolloutNightly && percentage !== '') {
      throw new Error('desktop rollout: select rollout_stable, rollout_develop or rollout_nightly when specifying rollout_percentage')
    }
  }
  const base = `repos/${repository}/actions/runs/${inputs.package_run_id}`
  const latest = inputs.package_run_attempt ? undefined : api(base)
  const attempt = inputs.package_run_attempt || String(latest && typeof latest === 'object' && 'run_attempt' in latest ? latest.run_attempt : '')
  if (!/^[1-9]\d*$/u.test(attempt)) throw new Error('desktop publish: GitHub returned an invalid attempt')
  const pages = api(`${base}/artifacts?per_page=100`, true)
  if (!Array.isArray(pages) || pages.some(page => !Array.isArray(page.artifacts)
    || page.artifacts.some(artifact => typeof artifact.name !== 'string'))) {
    throw new Error('desktop publish: GitHub returned invalid artifact metadata')
  }
  for (const { name } of pages.flatMap(page => page.artifacts)) {
    if (!name.replace(/\.(?:zip|dmg)$/u, '').replace(/-(?:metadata|update)$/u, '').endsWith(`-${inputs.package_run_id}-${attempt}`)) continue
    let qualification = ''
    if (/^windows-(?:arm64|x64)-unsigned-/u.test(name)) qualification = 'unsigned'
    else if (/^macos-(?:arm64|x64)-unnotarized-debug-/u.test(name)) qualification = 'unnotarized'
    const diagnostic = desktopPublishQualificationError(qualification)
    if (diagnostic) throw new Error(diagnostic)
  }
  return attempt
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  const env = process.env
  if (!env.GITHUB_EVENT_PATH || !env.GITHUB_REPOSITORY || !env.GITHUB_OUTPUT) throw new Error('desktop publish: Actions context required')
  const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8'))
  const attempt = preflightDesktopPublish(env.GITHUB_REPOSITORY, event.inputs, (path, paginate) =>
    JSON.parse(execFileSync('gh', ['api', ...(paginate ? ['--paginate', '--slurp'] : []), path],
      { encoding: 'utf8', timeout: 60_000, maxBuffer: 8 * 1024 * 1024 })))
  await appendFile(env.GITHUB_OUTPUT, `attempt=${attempt}\n`)
}
