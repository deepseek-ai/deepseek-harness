import { registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'

declare const ctx: Parameters<typeof registerTestAgent>[0]
declare const agent: Parameters<typeof registerTestAgent>[1]

registerTestAgent(ctx, agent)
const id = agent.session.id
// @ts-expect-error -- The registry requires a complete runtime Agent.
registerTestAgent(ctx, { id })
