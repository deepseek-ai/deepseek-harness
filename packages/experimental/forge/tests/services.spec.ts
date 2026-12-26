import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { ForgeActionService } from '../src/actions.ts'
import { ForgeCodeService } from '../src/code.ts'
import { ForgeDiscussionService } from '../src/discussion.ts'
import ForgeService from '../src/index.ts'
import { ForgeReviewService } from '../src/review.ts'
import { ForgeStatusService } from '../src/status.ts'
import { ForgeViewerService } from '../src/viewer.ts'
import { forgeContext, ref } from './fake-provider.ts'

let ctx: Context | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
})

describe('forge sub-services', () => {
  it('provides one service per domain beside the registry', async () => {
    ctx = await forgeContext()

    expect(ctx.forge.status).toBeInstanceOf(ForgeStatusService)
    expect(ctx.forge.actions).toBeInstanceOf(ForgeActionService)
    expect(ctx.forge.code).toBeInstanceOf(ForgeCodeService)
    expect(ctx.forge.review).toBeInstanceOf(ForgeReviewService)
    expect(ctx.forge.discussion).toBeInstanceOf(ForgeDiscussionService)
    expect(ctx.forge.viewer).toBeInstanceOf(ForgeViewerService)
  })

  it('serves a plugin the sub-services it injects and refuses the ones it does not', async () => {
    ctx = await forgeContext()
    const read = Promise.withResolvers<unknown>()
    const unlisted = Promise.withResolvers<() => unknown>()

    await ctx.plugin({
      inject: ['forge', 'forge:status'],
      apply(child: Context) {
        read.resolve(child.forge.status.latest(ref(1)) ?? 'no status yet')
        unlisted.resolve(() => child.forge.review)
      },
    })

    await expect(read.promise).resolves.toBe('no status yet')
    expect(await unlisted.promise).toThrow('cannot get property "forge:review" without inject')
  })

  it('withdraws the sub-services with the registry', async () => {
    const root = new Context()
    ctx = root
    const loaded: string[] = []
    const fiber = root.plugin(ForgeService)
    await fiber
    await root.plugin({
      inject: ['forge', 'forge:status'],
      apply() {
        loaded.push('consumer')
      },
    })
    expect(loaded).toEqual(['consumer'])

    await fiber.dispose()

    expect(root.get('forge:status', false)).toBeUndefined()
    expect(root.get('forge', false)).toBeUndefined()
  })
})
