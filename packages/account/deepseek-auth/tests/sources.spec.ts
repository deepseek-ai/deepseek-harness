/** Registering and disposing a credential source, and the event that reports both. */
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { DeepSeekAuthError } from '@deepseek-ai/dsh-deepseek-auth'
import { accountSource } from './account-source.ts'
import { candidate, disposeMounted, mount, request } from './harness.ts'

afterEach(disposeMounted)

const signIn = request({ billing: 'account' })

it('serves a candidate listed before its source registered, and stops after the registration is disposed', async () => {
  const ctx = await mount()
  const listed = candidate(ctx.deepseekAuth.candidates(signIn)[0])
  expect(await listed.configured()).toBe(false)
  const dispose = ctx.deepseekAuth.registerSource(accountSource({ token: () => 'account-token' }))
  expect(await listed.configured()).toBe(true)
  expect((await listed.resolve())?.headers).toEqual({ 'x-dsh-auth-token': 'account-token' })
  dispose()
  expect(await listed.resolve()).toBeUndefined()
  expect(await ctx.deepseekAuth.authorize(signIn)).toBeUndefined()
})

it('announces each registration and each disposal', async () => {
  const ctx = await mount()
  const changed = vi.fn()
  ctx.on('deepseek-auth/sources-changed', changed)
  const dispose = ctx.deepseekAuth.registerSource(accountSource({ token: () => undefined }))
  expect(changed).toHaveBeenCalledTimes(1)
  dispose()
  expect(changed).toHaveBeenCalledTimes(2)
})

it('removes a source registered as an effect when its owner is disposed', async () => {
  const ctx = await mount()
  const owner = ctx.plugin({
    inject: ['deepseekAuth'],
    apply(scope: Context) { scope.effect(() => scope.deepseekAuth.registerSource(accountSource({ token: () => 'account-token' }))) },
  })
  await owner
  expect(await ctx.deepseekAuth.authorize(signIn)).toMatchObject({ kind: 'account' })
  await owner.dispose()
  expect(await ctx.deepseekAuth.authorize(signIn)).toBeUndefined()
})

it.each(['account', 'api-key'] as const)('refuses a second source of the %s kind, whose first is registered or built in', async (kind) => {
  const ctx = await mount({ account: accountSource({ token: () => 'first' }) })
  const second = { ...accountSource({ token: () => 'second' }), kind }
  const failure = (() => { try { return ctx.deepseekAuth.registerSource(second) } catch (error) { return error } })()
  expect(failure).toBeInstanceOf(DeepSeekAuthError)
  expect(failure).toMatchObject({ code: 'DUPLICATE_SOURCE', message: `deepseek-auth: the ${kind} source is already registered` })
  expect((await ctx.deepseekAuth.authorize(signIn))?.headers).toEqual({ 'x-dsh-auth-token': 'first' })
})
