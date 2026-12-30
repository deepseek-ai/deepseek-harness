import { Context, FiberState } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent } from '@deepseek-ai/dsh-agent'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ApprovalService, { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import { checkpointRowsOf, createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'

async function harness() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.use(SessionStore)
  await ctx.use(PersistedSessionDataService)
  const registry = ctx.use(SessionProjectionRegistry)
  await registry
  return { ctx, registry }
}

function agentFor(session: Session): Agent {
  return { session } as Agent
}

function deferRegistration() {
  const entered = Promise.withResolvers<undefined>()
  const resume = Promise.withResolvers<undefined>()
  // oxlint-disable-next-line typescript/unbound-method -- call(this, ...) preserves the injecting scope's registration ownership.
  const register = SessionProjectionRegistry.prototype.register
  const spy = vi.spyOn(SessionProjectionRegistry.prototype, 'register').mockImplementation(async function (this: SessionProjectionRegistry, definition) {
    const handle = await register.call(this, definition)
    entered.resolve(undefined)
    await resume.promise
    return handle
  })
  onTestFinished(() => { resume.resolve(undefined); spy.mockRestore() })
  return { entered: entered.promise, release: () => { resume.resolve(undefined) } }
}

describe('approval state', () => {
  it('keeps only the current policy and turn flag after a long history', async () => {
    const { ctx } = await harness()
    await ctx.use(ApprovalService)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('approval-long-history') })
    setApprovalPolicy(session, 'ask')
    session.append('turn/start', { turn: 1 })
    for (let turn = 1; turn <= 1_000; turn++) {
      setApprovalPolicy(session, 'never')
      session.append('turn/end', { turn, reason: { kind: 'completed' } })
      session.append('turn/start', { turn: turn + 1 })
      setApprovalPolicy(session, 'ask')
    }
    expect(checkpointRowsOf(ctx, session)['approvalState']?.val).toEqual({ policy: 'ask', turnOpen: true })
    expect(ctx.approval.overrideOf(session)).toBe('ask')
  })

  it('waits for its required registry before exposing the service', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.use(SessionStore)
    const owner = ctx.use(ApprovalService)
    expect(ctx.get('approval')).toBeUndefined()
    await ctx.use(PersistedSessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await owner
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('approval-registry-wait') })
    setApprovalPolicy(session, 'ask')
    session.append('turn/start', { turn: 1 })
    setApprovalPolicy(session, 'never')
    expect(ctx.approval.overrideOf(session)).toBe('never')
    await expect(ctx.approval.request({ agent: agentFor(session), toolName: 'echo' })).resolves.toBe('rejected')
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await expect(ctx.approval.request({ agent: agentFor(session), toolName: 'echo' })).rejects.toThrow('outside an open turn')
  })

  it('rebuilds policy and turn state before a replacement service becomes ready without replaying decisions', async () => {
    const { ctx } = await harness()
    const owner = ctx.use(ApprovalService)
    await owner
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('approval-replacement-rebuild') })
    expect(ctx.approval.overrideOf(session)).toBeUndefined()
    await expect(ctx.approval.request({ agent: agentFor(session), toolName: 'echo' })).rejects.toThrow('outside an open turn')

    session.append('turn/start', { turn: 1 })
    session.append('turn/start', { turn: 1 })
    setApprovalPolicy(session, 'never')
    setApprovalPolicy(session, 'never')
    session.append('step/start', { turn: 1, step: 1 })
    const rows = checkpointRowsOf(ctx, session)
    const cut = session.seq
    expect(rows['approvalState']).toEqual({
      ver: 1,
      seq: cut - 1,
      val: { policy: 'never', turnOpen: true },
    })
    expect(ctx.sessionProjections.getProjections(session).values).not.toHaveProperty('approvalState')

    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    setApprovalPolicy(session, 'ask')
    await owner.dispose()
    const answerer = vi.fn(() => Promise.resolve<'allowed-once'>('allowed-once'))
    ctx.on('approval/request', answerer)
    const before = session.seq
    await ctx.use(ApprovalService)
    expect(ctx.approval.overrideOf(session)).toBe('ask')
    await expect(ctx.approval.request({ agent: agentFor(session), toolName: 'echo' })).rejects.toThrow('outside an open turn')
    expect(session.seq).toBe(before)
    expect(answerer).not.toHaveBeenCalled()

    session.append('turn/start', { turn: 2 })
    await expect(ctx.approval.request({ agent: agentFor(session), toolName: 'echo' })).resolves.toBe('allowed-once')
    expect(answerer).toHaveBeenCalledOnce()
    expect(session.snapshotEvents().slice(-2).map(event => event.type)).toEqual(['approval/asked', 'approval/decided'])
    expect(checkpointRowsOf(ctx, session)['approvalState']?.val).toEqual({ policy: 'ask', turnOpen: true })
  })

  it('uses the retained reader for current reads and releases the unit with the service', async () => {
    const { ctx } = await harness()
    const service = ctx.use(ApprovalService)
    await service
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('approval-retained-reader') })
    setApprovalPolicy(session, 'never')
    expect(ctx.approval.overrideOf(session)).toBe('never')
    const read = vi.spyOn(session, 'eventAt')
    const snapshot = vi.spyOn(session, 'snapshotEvents')
    expect(ctx.approval.overrideOf(session)).toBe('never')
    expect(ctx.approval.overrideOf(session)).toBe('never')
    expect(read).not.toHaveBeenCalled()
    expect(snapshot).not.toHaveBeenCalled()
    const row = checkpointRowsOf(ctx, session)['approvalState']

    await service.dispose()
    session.append('turn/start', { turn: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    // The released unit keeps its last row and folds no event after the unload.
    expect(checkpointRowsOf(ctx, session)).toHaveProperty('approvalState', row)
    expect(checkpointRowsOf(ctx, await createLiveSession(ctx, { id: brandString<SessionId>('approval-after-unit-release') }))).not.toHaveProperty('approvalState')
    await ctx.use(ApprovalService)
    expect(ctx.approval.overrideOf(session)).toBe('never')
    expect(checkpointRowsOf(ctx, session)['approvalState']?.val).toEqual({ policy: 'never', turnOpen: false })
  })

  it('waits for registration before activating its synchronous readers and prompt', async () => {
    const { ctx } = await harness()
    await ctx.use(SystemPrompt)
    const registration = deferRegistration()
    const fiber = ctx.use(ApprovalService)
    await registration.entered
    expect(fiber.state).toBe(FiberState.LOADING)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('approval-registration-wait') })
    setApprovalPolicy(session, 'never')
    const loadingPrompt = await ctx.systemPrompt.assemble({ agent: agentFor(session) })
    expect(loadingPrompt.contexts).not.toContainEqual(expect.objectContaining({ name: 'approval:policy' }))
    registration.release()
    await fiber
    const read = vi.spyOn(session, 'eventAt')
    const snapshot = vi.spyOn(session, 'snapshotEvents')
    expect(ctx.approval.overrideOf(session)).toBe('never')
    const prompt = await ctx.systemPrompt.assemble({ agent: agentFor(session) })
    expect(prompt.contexts.find(entry => entry.name === 'approval:policy')?.text).toContain('Approval prompts are disabled')
    session.append('turn/start', { turn: 1 })
    await expect(ctx.approval.request({ agent: agentFor(session), toolName: 'echo' })).resolves.toBe('rejected')
    expect(read).not.toHaveBeenCalled()
    expect(snapshot).not.toHaveBeenCalled()
  })

  it('fails activation when its projection registration fails', async () => {
    const { ctx } = await harness()
    await ctx.sessionProjections.register({
      key: 'approvalState', stateVersion: 2, stateSchema: z.string(),
      init: () => '', apply: state => state,
    })
    const errorLog = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
    onTestFinished(() => { errorLog.mockRestore() })
    const fiber = ctx.use(ApprovalService)
    await expect(fiber.then().then(() => undefined, (error: unknown) =>
      error instanceof Error ? error.message : String(error),
    )).resolves.toContain('stateVersion')
    expect(fiber.state).toBe(FiberState.FAILED)
    expect(errorLog).toHaveBeenCalled()
  })

  it('fails activation when its policy prompt registration fails', async () => {
    const { ctx } = await harness()
    await ctx.use(SystemPrompt)
    vi.spyOn(ctx.systemPrompt, 'context').mockImplementation(() => { throw new Error('prompt registration failed') })
    await expect(ctx.use(ApprovalService)).rejects.toThrow('prompt registration failed')
  })

  it('provides the same policy when the optional prompt service loads or restarts later', async () => {
    const { ctx } = await harness()
    await ctx.use(ApprovalService)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('approval-late-prompt') })
    setApprovalPolicy(session, 'never')
    const promptOwner = ctx.use(SystemPrompt)
    await promptOwner
    const context = { agent: agentFor(session) }
    const first = (await ctx.systemPrompt.assemble(context)).contexts.filter(entry => entry.name === 'approval:policy')
    expect(first).toHaveLength(1)
    expect(first[0]?.text).toContain('Approval prompts are disabled')
    await promptOwner.dispose()
    await ctx.use(SystemPrompt)
    const replacement = (await ctx.systemPrompt.assemble(context)).contexts.filter(entry => entry.name === 'approval:policy')
    expect(replacement).toEqual(first)
  })

  it('withdraws the service while its required registry is unavailable', async () => {
    const { ctx, registry } = await harness()
    await ctx.use(ApprovalService)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('approval-registry-withdrawn') })
    setApprovalPolicy(session, 'never')
    expect(ctx.approval.overrideOf(session)).toBe('never')
    await registry.dispose()
    expect(ctx.get('approval')).toBeUndefined()

    await ctx.use(SessionProjectionRegistry)
    await ctx.fiber
    const next = await createLiveSession(ctx, { id: brandString<SessionId>('approval-registry-restored') })
    setApprovalPolicy(next, 'ask')
    expect(ctx.approval.overrideOf(next)).toBe('ask')
    expect(checkpointRowsOf(ctx, next)['approvalState']?.val).toEqual({ policy: 'ask', turnOpen: false })
  })

  it('does not publish a handle delivered after its owning service is disposed', async () => {
    const { ctx } = await harness()
    await ctx.use(SystemPrompt)
    const errorLog = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
    onTestFinished(() => { errorLog.mockRestore() })
    const registration = deferRegistration()
    const fiber = ctx.use(ApprovalService)
    await registration.entered
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('approval-handle-after-dispose') })
    setApprovalPolicy(session, 'never')
    const row = checkpointRowsOf(ctx, session)['approvalState']
    const unloading = fiber.dispose()
    registration.release()
    await unloading
    session.append('turn/start', { turn: 1 })
    expect(checkpointRowsOf(ctx, session)).toHaveProperty('approvalState', row)
    expect(checkpointRowsOf(ctx, await createLiveSession(ctx, { id: brandString<SessionId>('approval-after-service-unload') }))).not.toHaveProperty('approvalState')
    expect(ctx.get('approval')).toBeUndefined()
    const prompt = await ctx.systemPrompt.assemble({ agent: agentFor(session) })
    expect(prompt.contexts).not.toContainEqual(expect.objectContaining({ name: 'approval:policy' }))
    expect(errorLog).not.toHaveBeenCalled()
  })
})
