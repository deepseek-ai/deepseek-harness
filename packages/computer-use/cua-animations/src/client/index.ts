/** Optional pointer renderer for application previews. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-app-cast/client'
import { Pointer } from './Pointer.tsx'

/** Wait for the Client slot registry independently of the preview plugin. */
export const inject = ['slots']

/**
 * Contribute the pointer only while application previews declare the post-effect slot.
 * @param ctx Client plugin scope.
 */
export function apply(ctx: Context): void {
  ctx.slots.inject('app-cast.post-effect', () => ctx.slots.register({
    name: 'app-cast.post-effect', key: 'cua-pointer',
  }, Pointer))
}
