/** Test-only IPC assertions over Agent Mode and profile management. */
import { executeModelToolFixture, stepToolNames } from '@deepseek-ai/dsh-tool-testkit'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'

export const inject = ['agents', 'agentPresets', 'systemPrompt', 'tools', 'pluginManager', 'permissionPresets']

export function apply(ctx, config) {
  const receive = message => {
    if (message !== 'initial' && message !== 'restart') return
    void inspect(message).then(result => process.send({ result }), error => process.send({ error: String(error.stack ?? error) }))
  }
  ctx.effect(() => {
    process.on('message', receive)
    return () => process.off('message', receive)
  })
  async function inspect(phase) {
    const handles = []
    let activeSession
    let answer = 'rejected'
    const approvals = []
    const disposeApproval = ctx.on('approval/request', (request, next) => {
      if (request.toolName !== 'plugin_manager') return next()
      approvals.push(answer)
      return Promise.resolve(answer)
    }, { prepend: true })
    const make = async id => {
      const handle = await ctx.agents.create({ sessionId: id, cwd: process.cwd(),
        setup: scope => ctx.agentPresets.mount(scope, 'ptc').then(() => undefined) })
      handles.push(handle)
      return handle.agent
    }
    const names = async agent => stepToolNames(await ctx.systemPrompt.assemble({
      scope: agent, agent, toolStep: ToolStep.capture(ctx.tools, agent),
    }))
    try {
      const first = await make(`${phase}-first`)
      const before = await names(first)
      const run = (id, code) => executeModelToolFixture(ctx, {
        name: 'run_code', agent: first, arguments: { code, description: 'Check MCP plugin management' },
        callId: `${phase}-${id}`, signal: new AbortController().signal,
      })
      const manage = args => run(answer, `inspect(await tools.plugin_manager(${JSON.stringify(args)}))`)
      const change = async args => {
        const response = await manage(args)
        if (response.isError) throw new Error(JSON.stringify(response.content))
        return JSON.parse(response.content[0].text)
      }
      ctx.permissionPresets.set(first.session, 'workspace-write')
      first.session.append('turn/start', { turn: 1 })
      activeSession = first.session
      const denied = await manage({ action: 'install_bundle', target: config.bundle })
      const afterDenied = await names(first)
      const bundlesAfterDenied = await ctx.pluginManager.listBundles()
      answer = 'allowed-once'
      const result = phase === 'initial'
        ? await change({ action: 'install_bundle', target: config.bundle })
        : await ctx.pluginManager.listBundles()
      const second = await make(`${phase}-second`)
      const after = await names(first)
      const other = await names(second)
      const ping = await run('ping', 'inspect(await tools.mcp__demo__ping({}))')
      const removed = phase === 'restart'
        ? await change({ action: 'remove_bundle', target: '@test/agent-mode-mcp' }) : undefined
      return { approvals, permission: ctx.permissionPresets.current(first.session), before, denied, afterDenied, bundlesAfterDenied, result, after, other, ping, removed, remaining: await names(first) }
    } finally {
      disposeApproval()
      activeSession?.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      await Promise.all(handles.map(handle => handle.dispose()))
    }
  }
}
