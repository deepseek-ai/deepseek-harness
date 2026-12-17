/** Native root registry for direct tool calls, optionally limited by name. @module */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'

export { NativeToolRegistry }

/** Cordis plugin name. */
export const name = 'native-tool-registry'
/** Tool registration and scoped dispatch. */
export const inject = ['tools']

/** Limits on the tools offered by this root. */
export interface Config {
  /** Names this root may declare and execute. Omit to offer all visible tools or pass an empty list to offer none. */
  allow?: string[] | undefined
}

/** Preserve the distinction between an omitted list and an empty one. */
export const Config: z<Config> = z.object({
  allow: z.union([z.array(z.string().min(1).required()), z.const(undefined)]),
})

/**
 * Install a native root that filters the live registrations of each Agent, including its own.
 * The root keeps the registrations it received after unloading, so accepted batches settle their calls.
 * @param ctx - context owning the root selection and its lifetime.
 * @param config - optional list of tool names to admit.
 */
export function apply(ctx: Context, config?: Config): void {
  const root = new NativeToolRegistry()
  if (config?.allow === undefined) {
    ctx.tools.setRoot(root)
    return
  }
  const allowed = new Set(config.allow)
  ctx.tools.setRoot({
    register: root.register.bind(root),
    include: root.include.bind(root),
    get: (name, scope) => allowed.has(name) ? root.get(name, scope) : undefined,
    getAll: scope => root.getAll(scope).filter(tool => allowed.has(tool.name)),
  })
}
