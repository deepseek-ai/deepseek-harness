/** Resolve publication settings from the original machine's retained package before deployment approval. */
import { appendFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { z } from 'zod'
import { desktopReleasesRoot } from './desktop-releases-root.ts'
import { verifyRetainedDesktopRelease } from './desktop-release-store.ts'
import { desktopDeploymentEnvironment, resolveDesktopPublishRoute } from './desktop-publish-route.ts'

/**
 * Verify a retained package against GitHub selection evidence, source history and required reviewers.
 * @param env Selected attempt and current runner context; no signing or upload credentials are needed.
 * @param api Read-only GitHub API used for source and Environment checks.
 * @param readManifest Inventory verifier; metadata-only consumers supply the manifest reader.
 * @param publishInputs COS publication inputs. Rollout operations omit them and require reviewers.
 * @returns Verified package route with the deployment environment selected for the retained package and requested publication.
 */
export async function resolveRetainedDesktopPublication(env: NodeJS.ProcessEnv, api: (path: string) => unknown,
  readManifest = verifyRetainedDesktopRelease, publishInputs?: NodeJS.ProcessEnv) {
  const selection = z.object({ run: z.object({ id: z.number().int().positive(), run_attempt: z.number().int().positive() }).loose(),
    jobs: z.array(z.unknown()), routes: z.unknown(), runnerName: z.string() }).parse(JSON.parse(env.DESKTOP_PACKAGE_SELECTION || '{}'))
  if (!env.GITHUB_REPOSITORY || env.RUNNER_NAME !== selection.runnerName) throw new Error('desktop publish: task was dispatched to a different machine')
  const manifest = await readManifest(desktopReleasesRoot(env), String(selection.run.id), String(selection.run.run_attempt))
  const route = resolveDesktopPublishRoute(env.GITHUB_REPOSITORY, selection.run, manifest, selection.jobs, selection.routes)
  if (route.runnerName !== env.RUNNER_NAME) throw new Error('desktop publish: retained package belongs to another machine')
  const inputs = publishInputs ?? env
  if (route.target === 'linux-x64' && [inputs.DESKTOP_UPLOAD_WEBSITE, inputs.DESKTOP_PUBLISH_STABLE,
    inputs.DESKTOP_PUBLISH_DEVELOP, inputs.DESKTOP_ROLLOUT_STABLE, inputs.DESKTOP_ROLLOUT_DEVELOP].includes('true')) {
    throw /* plain-error: The packaging CLI reports invalid publication settings and exits. */ new Error('desktop publish: Linux supports only the test nightly feed')
  }
  const repository = env.GITHUB_REPOSITORY
  const source = z.object({ sha: z.string() }).parse(await api(`repos/${repository}/commits/${route.commit}`))
  if (source.sha !== route.commit) throw new Error('desktop publish: source commit not found')
  if (!/^dsh-v[0-9][0-9A-Za-z.-]*$/u.test(route.sourceRef)) {
    const comparison = z.object({ status: z.string() }).parse(await api(`repos/${repository}/compare/${route.commit}...${encodeURIComponent(`refs/heads/${route.sourceRef}`)}`))
    if (!['ahead', 'identical'].includes(comparison.status)) throw new Error('desktop publish: source is not on the selected repository branch')
  } else {
    const tagged = z.object({ sha: z.string() }).parse(await api(`repos/${repository}/commits/${encodeURIComponent(`refs/tags/${route.sourceRef}`)}`))
    if (tagged.sha !== route.commit) throw new Error('desktop publish: source tag changed')
  }
  const nightlyFeedOnly = publishInputs?.DESKTOP_PUBLISH_NIGHTLY === 'true' && publishInputs.DESKTOP_PUBLISH_STABLE === 'false'
    && publishInputs.DESKTOP_PUBLISH_DEVELOP === 'false' && publishInputs.DESKTOP_UPLOAD_WEBSITE === 'false'
  const deploymentEnvironment = desktopDeploymentEnvironment(route, nightlyFeedOnly)
  const environment = z.object({ protection_rules: z.array(z.object({ type: z.string(), reviewers: z.array(z.unknown()).optional() })) })
    .parse(await api(`repos/${repository}/environments/${deploymentEnvironment}`))
  if (deploymentEnvironment !== 'desktop-production-nightly'
    && !environment.protection_rules.some(rule => rule.type === 'required_reviewers' && (rule.reviewers?.length ?? 0) > 0)) {
    throw new Error(`desktop publish: ${deploymentEnvironment} requires configured reviewers`)
  }
  return { ...route, deploymentEnvironment }
}

/**
 * Create the read-only GitHub verifier used on self-hosted publication machines.
 * @param env Actions API origin and token; no gh installation is required.
 * @returns A bounded JSON reader whose responses are validated by the route resolver.
 */
export function retainedDesktopPublishApi(env: NodeJS.ProcessEnv): (path: string) => Promise<unknown> {
  if (!env.GH_TOKEN) throw new Error('desktop publish: API token required')
  return async (path) => {
    const response = await fetch(`${env.GITHUB_API_URL || 'https://api.github.com'}/${path}`, {
      headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(60_000),
    })
    if (!response.ok) throw new Error(`desktop publish: GitHub verification request failed (HTTP ${response.status})`)
    return response.json() as Promise<unknown>
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  const env = process.env
  if (!env.GITHUB_OUTPUT || !env.GH_TOKEN) throw new Error('desktop publish: Actions output and API token required')
  const route = await resolveRetainedDesktopPublication(env, retainedDesktopPublishApi(env), verifyRetainedDesktopRelease, env)
  await appendFile(env.GITHUB_OUTPUT, `route=${JSON.stringify(route)}\npreset=${route.preset}\ndeployment-environment=${route.deploymentEnvironment}\n`)
}
