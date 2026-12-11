import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Built-artifact smoke for the first generated Remote: plain Node boots the
 * Host and Browser bundle handoffs, then crosses the shared `/api` HTTP route.
 */

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const root = resolve(packageDir, '../../..')
const artifact = (path: string): string => join(root, path)
const artifactUrl = (path: string): string => pathToFileURL(artifact(path)).href

const requiredArtifacts = [
  'packages/client/connection/lib/client.browser.js',
  'packages/client/connection/lib/index.js',
  'packages/host/authentication-token/lib/index.js',
  'packages/api/remotes/lib/client.js',
  'packages/core/agent/lib/index.js',
  'packages/core/agent/lib/types/testing.js',
  'packages/core/session/lib/index.js',
  'packages/core/session-store/lib/index.js',
  'packages/util/brand/lib/index.js',
  'packages/goal/goal/lib/index.js',
  'packages/goal/goal/lib/typert.host.js',
  'packages/api/gateway/lib/client.browser.js',
  'packages/api/gateway/lib/index.js',
  'packages/api/remote-access/lib/index.js',
  'packages/typert/registry/lib/client.browser.js',
  'packages/typert/registry/lib/index.js',
  'packages/session/session-projection/lib/index.js',
  'packages/test-support/agent-loop-testkit/lib/index.js',
].every(path => existsSync(artifact(path)))

describe.skipIf(!requiredArtifacts)('Goal Remote built LIB chain', () => {
  it('runs root and Agent-scoped calls through generated bundles and real HTTP', async () => {
    const urls = Object.fromEntries(Object.entries({
      agent: 'packages/core/agent/lib/index.js',
      agentTesting: 'packages/core/agent/lib/types/testing.js',
      brand: 'packages/util/brand/lib/index.js',
      apiGatewayClient: 'packages/api/gateway/lib/client.browser.js',
      apiGatewayHost: 'packages/api/gateway/lib/index.js',
      connectionClient: 'packages/client/connection/lib/client.browser.js',
      connectionHost: 'packages/client/connection/lib/index.js',
      tokenProvider: 'packages/host/authentication-token/lib/index.js',
      goal: 'packages/goal/goal/lib/index.js',
      goalTypert: 'packages/goal/goal/lib/typert.host.js',
      remoteAccess: 'packages/api/remote-access/lib/index.js',
      registryClient: 'packages/typert/registry/lib/client.browser.js',
      registryHost: 'packages/typert/registry/lib/index.js',
      remotesClient: 'packages/api/remotes/lib/client.js',
      session: 'packages/core/session-store/lib/index.js',
      sessionProjections: 'packages/session/session-projection/lib/index.js',
      agentLoopTestkit: 'packages/test-support/agent-loop-testkit/lib/index.js',
    }).map(([key, path]) => [key, artifactUrl(path)]))
    const script = `
      import { createServer } from 'node:http'
      import * as cordis from '@deepseek-ai/cordis'
      import * as zod from 'zod'

      const urls = ${JSON.stringify(urls)}
      const { Context } = cordis
      const { default: AgentRegistry } = await import(urls.agent)
      const { registerTestAgent } = await import(urls.agentTesting)
      const connectionHost = await import(urls.connectionHost)
      const { default: TypertRemoteService } = await import(urls.apiGatewayHost)
      const { default: RemoteAccessService } = await import(urls.remoteAccess)
      const { default: GoalService } = await import(urls.goal)
      const { default: SessionProjectionRegistry } = await import(urls.sessionProjections)
      const { TYPERT } = await import(urls.goalTypert)
      const { default: TypertRegistry } = await import(urls.registryHost)
      const { createUnpublishedSession, MemorySessionDataService } = await import(urls.agentLoopTestkit)
      const { brandString } = await import(urls.brand)

      const routes = []
      const credentialRecords = new Map()
      const host = new Context()
      await host.plugin(MemorySessionDataService)
      host.provide('webServer', {
        register(route) {
          routes.push(route)
          return () => { routes.splice(routes.indexOf(route), 1) }
        },
        tapIndex() { return () => {} },
        port: 0,
      })
      host.provide('credentials', {
        readRecord(key) { return Promise.resolve(credentialRecords.get(key)) },
        async modifyRecord(key, mutate) {
          const current = credentialRecords.get(key)
          const next = await mutate(current)
          if (next !== undefined) credentialRecords.set(key, next)
          return next ?? current
        },
      })
      await host.plugin({ inject: connectionHost.inject, apply: connectionHost.apply }).await()
      await host.plugin(TypertRegistry)
      await host.plugin(SessionProjectionRegistry)
      await host.plugin(AgentRegistry)
      await host.plugin(RemoteAccessService)
      await host.plugin(TypertRemoteService)
      await host.plugin(GoalService)
      host.typert.register(TYPERT)

      const makeAgent = async rawId => {
        const session = await createUnpublishedSession(host, { id: brandString(rawId) })
        return {
          id: session.id,
          options: {},
          session,
          ctx: host.extend(),
          status: 'idle',
          acceptsNextStep: false,
          send() {},
          updateInbox() { return 'not-found' },
          followup() {},
          steer() { return { outcome: Promise.resolve({ status: 'rejected' }) } },
          inject(input) { session.append('user/message', input, { surfaceOp: 'append' }) },
          reserveTurnAdmission() {},
          cancel() {},
          whenIdle() { return Promise.resolve() },
        }
      }
      const rootAgent = await makeAgent('built-root-agent')
      const scopedAgent = await makeAgent('built-scoped-agent')
      await registerTestAgent(host, rootAgent)
      await registerTestAgent(host, scopedAgent)

      const apiRoutes = routes.filter(route => route.path === '/api')
      if (apiRoutes.length !== 1) {
        throw new Error('Connection did not register exactly one /api route')
      }
      const apiRoute = apiRoutes[0]
      const server = createServer((request, response) => {
        void host.waterfall(host.webServer, 'webserver/request', request, response, async () => {
          const admission = host.connection.admit(request)
          if ('rejection' in admission) {
            response.writeHead(admission.rejection)
            response.end()
            return
          }
          await apiRoute.handler(request, response, admission.peer)
        })
      })
      await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
      const address = server.address()
      if (address === null || typeof address === 'string') throw new Error('HTTP server has no TCP address')
      const origin = 'http://127.0.0.1:' + String(address.port)
      // The browser emulation below installs page globals the Client halves
      // read; the finally restores this process's own values.
      const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
      const previousFetch = globalThis.fetch
      try {
        globalThis.document = { baseURI: origin + '/' }
        await host.plugin(await import(urls.tokenProvider), { cookieMaxAgeDays: 30 }).await()
        const entries = []
        host.emit(host.webServer, 'webserver/entry-url', origin + '/', entries)
        if (entries.length !== 1) throw new Error('Token did not contribute exactly one login URL')
        const launchUrl = entries[0].url
        const unauthorized = await fetch(origin + '/api')
        const unauthorizedStatus = unauthorized.status
        await unauthorized.text()
        const login = await fetch(launchUrl, { redirect: 'manual' })
        const setCookie = login.headers.get('set-cookie')
        if (login.status !== 303 || setCookie === null) throw new Error('browser token exchange failed')
        const cookie = setCookie.split(';', 1)[0]
        globalThis.fetch = (input, init = {}) => {
          const headers = new Headers(init.headers)
          headers.set('cookie', cookie)
          return previousFetch(new URL(input, document.baseURI), { ...init, headers })
        }

        const handoffs = new Map()
        globalThis.window = {
          __ModuleLoader__: {
            load(handoff) { handoffs.set(handoff.id, handoff) },
          },
        }
        globalThis.location = { hostname: '127.0.0.1', origin, search: '' }
        await import(urls.registryClient)
        await import(urls.connectionClient)
        await import(urls.apiGatewayClient)
        await import(urls.remotesClient)

        const instantiate = id => {
          const handoff = handoffs.get(id)
          if (handoff === undefined) throw new Error('missing Client bundle handoff ' + id)
          return handoff.factory(specifier => {
            if (specifier === '@deepseek-ai/cordis') return cordis
            if (specifier === 'zod') return zod
            throw new Error('unexpected Client external ' + specifier)
          })
        }
        const client = new Context()
        for (const id of [
          '@deepseek-ai/dsh-typert-registry',
          '@deepseek-ai/dsh-client-connection',
          '@deepseek-ai/dsh-api-gateway',
          '@deepseek-ai/dsh-api-remotes',
        ]) {
          const plugin = instantiate(id)
          // The connection Client face reads its recovery timing from its synced Config; an absent value uses the defaults.
          const config = id === '@deepseek-ai/dsh-client-connection' ? { recovery: { get: () => undefined } } : undefined
          await client.plugin({ inject: plugin.inject, apply: plugin.apply }, config)
        }
        client.typert.contexts.registerClient('agent', {
          identity: candidate => 'builtAgentId' in candidate ? candidate.builtAgentId : undefined,
        })

        const invalidResult = await client.remote.goals.create(rootAgent.id, { objective: 1 })
        // Every generated method resolves to the RemoteResult envelope; the
        // business values below are what the assertions pin.
        const rootResult = await client.remote.goals.create(rootAgent.id, { objective: 'root goal' })
        const rootEdit = await client.remote.goals.edit(
          rootAgent.id,
          rootResult.value.ref,
          { objective: 'edited root goal' },
        )
        const agentContext = client.extend({ builtAgentId: scopedAgent.id })
        const scopedResult = await agentContext.remote.goals.create({ objective: 'scoped goal', maxGoalRounds: 3 })
        const result = {
          unauthorizedStatus,
          invalidResult,
          rootResult: rootResult.value,
          rootEdit: rootEdit.value,
          scopedResult: scopedResult.value,
          rootGoal: host.goals.get(rootAgent)?.objective,
          scopedGoal: host.goals.get(scopedAgent)?.objective,
          rootEvents: rootAgent.session.snapshotEvents().length,
          scopedEvents: scopedAgent.session.snapshotEvents().length,
        }

        await client.fiber.dispose()
        await new Promise((resolveClose, rejectClose) => server.close(error => {
          if (error === undefined) resolveClose()
          else rejectClose(error)
        }))
        await host.fiber.dispose()
        console.log(JSON.stringify(result))
      } finally {
        if (previousDocument === undefined) delete globalThis.document
        else Object.defineProperty(globalThis, 'document', previousDocument)
        globalThis.fetch = previousFetch
      }
    `

    const result = await runPlainNode(script)
    expect(result.killed, `stderr:\n${result.stderr}`).toBe(false)
    expect(result.signal, `stderr:\n${result.stderr}`).toBeNull()
    expect(result.exitCode, `stderr:\n${result.stderr}`).toBe(0)
    const output = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}') as {
      unauthorizedStatus: number
      invalidResult: { ok: boolean; error?: { code: string } }
      rootResult: { ref: { id: string; revision: number } }
      rootEdit: { objective: string; revision: number }
      scopedResult: { ref: { id: string; revision: number } }
      rootGoal: string
      scopedGoal: string
      rootEvents: number
      scopedEvents: number
    }
    expect(output).toMatchObject({
      unauthorizedStatus: 401,
      invalidResult: { ok: false, error: { code: 'gateway/input-invalid' } },
      rootResult: { ref: { revision: 1 } },
      rootEdit: { objective: 'edited root goal', revision: 2 },
      scopedResult: { ref: { revision: 1 } },
      rootGoal: 'edited root goal',
      scopedGoal: 'scoped goal',
      rootEvents: 2,
      scopedEvents: 1,
    })
    expect(output.rootResult.ref.id).toMatch(/^goal-/)
    expect(output.scopedResult.ref.id).toMatch(/^goal-/)
  }, 60_000)
})

/** Execute one ESM script without tsx or a TypeScript loader. */
function runPlainNode(script: string): Promise<{
  readonly exitCode: number | null
  readonly killed: boolean
  readonly signal: string | null
  readonly stdout: string
  readonly stderr: string
}> {
  return new Promise((resolveRun) => {
    execFile(process.execPath, ['--input-type=module', '-e', script], {
      cwd: packageDir,
      encoding: 'utf8',
      timeout: 55_000,
    }, (error, stdout, stderr) => {
      resolveRun({
        exitCode: error === null ? 0 : typeof error.code === 'number' ? error.code : null,
        killed: error?.killed === true,
        signal: error?.signal ?? null,
        stdout,
        stderr,
      })
    })
  })
}
