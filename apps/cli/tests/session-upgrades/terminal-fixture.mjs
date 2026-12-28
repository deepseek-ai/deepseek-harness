/** Create an isolated, user-owned test terminal with no profile or shell history. */
export const name = 'survey-terminal'
/** The installed terminal controller allocates and reaps the shell. */
export const inject = ['terminalController', 'agents']

/**
 * Supply a terminal to read in the disposable SDK project.
 * @param ctx - fixture plugin context.
 */
export function apply(ctx) {
  ctx.on('agent/created', async ({ agent, source }) => {
    if (source !== 'startup') return
    await ctx.terminalController.create(agent, {
      id: 'test-user-shell', cols: 60, rows: 20,
    }, new AbortController().signal)
  })
}
