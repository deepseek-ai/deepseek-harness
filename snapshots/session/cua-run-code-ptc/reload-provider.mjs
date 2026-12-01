export const inject = ['loader']

/** Reload the CUA provider after the model's last use of its retained handles. */
export function apply(ctx) {
  ctx.on('tools/execute', async (exec, next) => {
    const result = await next()
    if (exec.callId === 'cua_reuse') {
      const provider = [...ctx.loader.entries()].find(entry => entry.options.id === 'cua-run-code-fixture')
      await provider.update({ disabled: true })
      await provider.update({ disabled: false })
      await ctx.loader.await()
      await provider.fiber.await()
    }
    return result
  })
}
