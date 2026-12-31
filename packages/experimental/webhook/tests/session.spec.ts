import type { Context } from '@deepseek-ai/cordis'
import type { AgentOptions } from '@deepseek-ai/dsh-agent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {
  WebhookDeliveryId,
  WebhookRuleId,
  WebhookSourceId,
  VerifiedWebhookDelivery,
  WebhookSessionRequest,
} from '../src/index.ts'
import { createWebhookSession } from '../src/session.ts'

interface HarnessOptions {
  failAt?: 'permission-resolve' | 'preset-resolve' | 'standing' | 'workspace' | 'agent' | 'attach' | 'permission-set' | 'title' | 'followup'
  failDetach?: boolean
  failDispose?: boolean
  abortAt?: 'workspace' | 'agent' | 'attach' | 'permission-continuation'
  /** How many Workspaces start in the directory the registry resolves; one unless set. */
  starting?: number
}

interface SessionHarness {
  readonly ctx: Context
  readonly calls: string[]
  readonly messages: unknown[]
  readonly agentOptions: AgentOptions | undefined
  /** Header fields the new Session was created with. */
  readonly sessionMeta: unknown
  readonly agent: unknown
  readonly controller: AbortController
  readonly request: WebhookSessionRequest
}

const active: SessionHarness[] = []

afterEach(() => {
  active.length = 0
})

/** Build a same-process fake around the private creation transaction. */
function harness(options: HarnessOptions = {}): SessionHarness {
  const calls: string[] = []
  const messages: unknown[] = []
  let agentOptions: AgentOptions | undefined
  let sessionMeta: unknown
  const controller = new AbortController()
  const session = {
    id: 'webhook-session',
    header: { cwd: '/workspace' },
  }
  const agent = {
    id: 'webhook-session',
    session,
    followup(message: unknown) {
      calls.push('followup')
      if (options.failAt === 'followup') throw new Error('followup failed')
      messages.push(message)
    },
  }
  const handle = {
    agent,
    async dispose() {
      calls.push('dispose')
      if (options.failDispose) throw new Error('dispose failed')
    },
  }
  const workspace = {
    id: 'workspace-1',
    defaultEnvironmentId: 'environment-1',
    async attachSession() {
      calls.push('attach')
      if (options.abortAt === 'attach') controller.abort(new Error('abort after attach'))
      if (options.failAt === 'attach') throw new Error('attach failed')
    },
    async detachSession() {
      calls.push('detach')
      if (options.failDetach) throw new Error('detach failed')
    },
  }
  const fake = {
    logger: { warn: vi.fn() },
    permissionPresets: {
      resolve(name: string) {
        calls.push(`permission-resolve:${name}`)
        if (options.failAt === 'permission-resolve') throw new Error('permission resolve failed')
        return {}
      },
      set(_session: unknown, name: string) {
        calls.push(`permission-set:${name}`)
        if (options.abortAt === 'permission-continuation') queueMicrotask(() => {
          calls.push('abort')
          controller.abort(new Error('abort after permission setup'))
        })
        if (options.failAt === 'permission-set') throw new Error('permission set failed')
      },
    },
    agentDefaultModel: {
      currentSelection() {
        calls.push('default-model')
        return { provider: 'default-provider', model: 'default-model', reasoningEffort: 'high' }
      },
    },
    agentPresets: {
      async resolve(name: string) {
        calls.push(`preset-resolve:${name}`)
        if (options.failAt === 'preset-resolve') throw new Error('preset resolve failed')
        return { id: name }
      },
      async acquireScope(name: string) {
        calls.push(`standing:${name}`)
        if (options.failAt === 'standing') throw new Error('standing failed')
        return { key: {}, [Symbol.asyncDispose]: async () => {} }
      },
      async mount(_agentCtx: unknown, name: string) {
        calls.push(`mount:${name}`)
        return { id: name }
      },
    },
    workspaceRegistry: {
      // The registry resolves the requested path to the physical main directory of the default environment.
      environments: { mainDirectory: () => '/physical/workspace' },
      async findByMainDirectory(path: string) {
        calls.push(`workspace:${path}`)
        if (options.failAt === 'workspace') throw new Error('workspace failed')
        if (options.abortAt === 'workspace') controller.abort(new Error('abort after workspace'))
        return Array.from({ length: options.starting ?? 1 }, () => workspace)
      },
      async create(path: string) {
        calls.push(`workspace-create:${path}`)
        return workspace
      },
      get: (id: string) => id === workspace.id ? workspace : undefined,
    },
    agents: {
      async create(createOptions: {
        agentOptions: AgentOptions
        meta: unknown
        setup?: (ctx: unknown, agent: unknown) => Promise<void>
      }) {
        calls.push('agent-create')
        if (options.failAt === 'agent') throw new Error('agent failed')
        agentOptions = createOptions.agentOptions
        sessionMeta = createOptions.meta
        await createOptions.setup?.({}, agent)
        if (options.abortAt === 'agent') controller.abort(new Error('abort after agent'))
        return handle
      },
    },
    sessionTitle: {
      rename() {
        calls.push('title')
        if (options.failAt === 'title') throw new Error('title failed')
        return {}
      },
    },
  }
  const result: SessionHarness = {
    ctx: fake as unknown as Context,
    calls,
    messages,
    get agentOptions() { return agentOptions },
    get sessionMeta() { return sessionMeta },
    agent,
    controller,
    request: {
      workspacePath: '/workspace',
      title: 'Review PR',
      prompt: 'Review it',
      agentPreset: 'standard',
      permissionPreset: 'read-only',
    },
  }
  active.push(result)
  return result
}

const delivery: VerifiedWebhookDelivery = {
  kind: 'github',
  source: brandString<WebhookSourceId>('primary'),
  deliveryId: brandString<WebhookDeliveryId>('delivery'),
  event: { action: 'ready_for_review' },
  receivedAt: 1,
}

async function create(test: SessionHarness, request = test.request): Promise<unknown> {
  return createWebhookSession(
    test.ctx,
    delivery,
    brandString<WebhookRuleId>('review'),
    request,
    brandString<SessionId>('webhook-session'),
    test.controller.signal,
  )
}

describe('webhook Session creation', () => {
  it('preflights, mounts, attaches, configures, titles, and prompts in order', async () => {
    const test = harness()
    await create(test)
    expect(test.calls).toEqual([
      'default-model',
      'permission-resolve:read-only',
      'preset-resolve:standard',
      'standing:standard',
      'workspace:/workspace',
      'agent-create',
      'mount:standard',
      'attach',
      'permission-set:read-only',
      'title',
      'followup',
    ])
    expect(test.messages).toHaveLength(1)
    expect(test.messages[0]).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: 'Review it' }],
      source: {
        kind: 'webhook', provider: 'github', source: 'primary', deliveryId: 'delivery', ruleId: 'review',
      },
    })
  })

  it('uses a complete explicit model without consulting the default', async () => {
    const test = harness()
    await create(test, { ...test.request, model: { provider: 'p', model: 'm', maxTokens: 10 } })
    expect(test.calls).not.toContain('default-model')
    const withoutCap = harness()
    await create(withoutCap, { ...withoutCap.request, model: { provider: 'p', model: 'm' } })
    expect(withoutCap.calls).not.toContain('default-model')
    expect(withoutCap.agentOptions).toEqual({ provider: 'p', model: 'm' })
    expect(test.agentOptions).toEqual({ provider: 'p', model: 'm', maxTokens: 10 })
  })

  it('starts the Session in the main folder of the default environment of the Workspace', async () => {
    const test = harness()
    await create(test)
    expect(test.sessionMeta).toEqual({ cwd: '/physical/workspace', agentPreset: 'standard' })
  })

  it('starts the Session in the Workspace a request names by id, without resolving or creating one by a path', async () => {
    const test = harness()
    const { workspacePath: _path, ...rest } = test.request
    await create(test, { ...rest, workspaceId: 'workspace-1' as NonNullable<WebhookSessionRequest['workspaceId']> })
    expect(test.calls.filter(call => call.startsWith('workspace:'))).toEqual([])
    expect(test.calls).toContain('attach')
    expect(test.sessionMeta).toEqual({ cwd: '/physical/workspace', agentPreset: 'standard' })
  })

  it('creates no Session for a request that names a Workspace id no Workspace has', async () => {
    const test = harness()
    const { workspacePath: _path, ...rest } = test.request
    await expect(create(test, { ...rest, workspaceId: 'gone' as NonNullable<WebhookSessionRequest['workspaceId']> }))
      .rejects.toThrow('names no existing Workspace: "gone"')
    expect(test.calls).not.toContain('agent-create')
  })

  it('creates the Workspace of a directory that no Workspace starts in, and uses the one that does without creating', async () => {
    const none = harness({ starting: 0 })
    await create(none)
    const lookup = none.calls.indexOf('workspace:/workspace')
    expect(none.calls.slice(lookup, lookup + 2)).toEqual(['workspace:/workspace', 'workspace-create:/workspace'])
    const one = harness()
    await create(one)
    expect(one.calls).not.toContain('workspace-create:/workspace')
  })

  it('creates no Session for a directory that several Workspaces start in, which only an id tells apart', async () => {
    const test = harness({ starting: 2 })
    await expect(create(test)).rejects.toThrow('2 Workspaces start in "/physical/workspace"; the webhook Session request must name one by workspaceId')
    expect(test.calls).not.toContain('agent-create')
    expect(test.calls).not.toContain('attach')
  })

  it('passes the default route and reasoning effort as initial Agent options', async () => {
    const test = harness()
    await create(test)
    expect(test.agentOptions).toEqual({
      provider: 'default-provider', model: 'default-model', reasoningEffort: 'high',
    })
  })

  it.each([
    [null, /must be null or a Session request object/],
    [{}, /workspaceId or by workspacePath/],
    [{ workspaceId: 'w', workspacePath: '/w', title: 't', prompt: 'p', agentPreset: 'a', permissionPreset: 'x' }, /not both/],
    [{ workspaceId: ' ', title: 't', prompt: 'p', agentPreset: 'a', permissionPreset: 'x' }, /workspaceId must be a non-empty string/],
    [{ workspacePath: 'relative', title: 't', prompt: 'p', agentPreset: 'a', permissionPreset: 'x' }, /must be absolute/],
    [{ workspacePath: '/w', title: ' ', prompt: 'p', agentPreset: 'a', permissionPreset: 'x' }, /title/],
    [{ workspacePath: '/w', title: 't', prompt: '', agentPreset: 'a', permissionPreset: 'x' }, /prompt/],
    [{ workspacePath: '/w', title: 't', prompt: 'p', agentPreset: '', permissionPreset: 'x' }, /agentPreset/],
    [{ workspacePath: '/w', title: 't', prompt: 'p', agentPreset: 'a', permissionPreset: '' }, /permissionPreset/],
    [{ workspacePath: '/w', title: 't', prompt: 'p', agentPreset: 'a', permissionPreset: 'x', model: null }, /model must be an object/],
    [{ workspacePath: '/w', title: 't', prompt: 'p', agentPreset: 'a', permissionPreset: 'x', model: {} }, /provider/],
    [{ workspacePath: '/w', title: 't', prompt: 'p', agentPreset: 'a', permissionPreset: 'x', model: { provider: 'p', model: 'm', maxTokens: 0 } }, /maxTokens/],
  ] as const)('rejects malformed rule result %# before side effects', async (request, message) => {
    const test = harness()
    await expect(create(test, request as never)).rejects.toThrow(message)
    expect(test.calls).toEqual([])
  })

  it.each([
    'permission-resolve', 'preset-resolve', 'standing', 'workspace', 'agent', 'attach',
  ] as const)('contains a %s failure before prompt admission', async (failAt) => {
    const test = harness({ failAt })
    await expect(create(test)).rejects.toThrow()
    expect(test.calls).not.toContain('followup')
    if (failAt === 'attach') expect(test.calls).toContain('dispose')
  })

  it.each(['permission-set', 'title', 'followup'] as const)(
    'detaches and disposes after a %s failure',
    async (failAt) => {
      const test = harness({ failAt })
      await expect(create(test)).rejects.toThrow()
      expect(test.calls).toContain('detach')
      expect(test.calls).toContain('dispose')
    },
  )

  it('preserves the original failure while reporting rollback failures', async () => {
    const test = harness({ failAt: 'title', failDetach: true, failDispose: true })
    await expect(create(test)).rejects.toThrow('title failed')
    expect((test.ctx.logger.warn as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(2)
  })

  it.each(['workspace', 'agent', 'attach'] as const)('honors cancellation after %s settlement', async (abortAt) => {
    const test = harness({ abortAt })
    await expect(create(test)).rejects.toThrow(/abort after/)
    expect(test.calls).not.toContain('followup')
    if (abortAt !== 'workspace') expect(test.calls).toContain('dispose')
    if (abortAt === 'attach') expect(test.calls).toContain('detach')
  })

  it('admits the prompt synchronously after permission setup before a queued cancellation', async () => {
    const test = harness({ abortAt: 'permission-continuation' })
    await create(test)
    expect(test.calls.indexOf('followup')).toBeGreaterThan(test.calls.indexOf('permission-set:read-only'))
    expect(test.calls.indexOf('abort')).toBeGreaterThan(test.calls.indexOf('followup'))
    expect(test.calls).not.toContain('detach')
    expect(test.calls).not.toContain('dispose')
  })

})
