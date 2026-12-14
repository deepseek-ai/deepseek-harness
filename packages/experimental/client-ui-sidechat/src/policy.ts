/**
 * System-prompt section active while a Session has `origin: 'side'`, telling
 * the model it is answering in a side conversation under a read-only default
 * and withdrawing that guidance once a non-side conversation branches from it.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'

const SIDECHAT_SECTION_NAME = 'sidechat:policy'

const SIDECHAT_POLICY_TEXT = [
  'This is a side conversation forked from the main conversation at the point above.',
  'Messages and tool calls here do not appear in the main conversation, though workspace edits affect the shared files.',
  'Answer the user\'s side question directly using read-only inspection by default; do not modify files or run mutating commands unless the user explicitly asks.',
].join('\n')

const SIDECHAT_RETIREMENT_TEXT =
  'The earlier side-conversation read-only default no longer applies; handle requests under this session\'s normal permissions and instructions.'

/**
 * Register the `sidechat:policy` system-prompt section for this plugin's lifetime.
 * @param ctx - Host context providing `systemPrompt`.
 */
export function registerSidechatPrompt(ctx: Context): void {
  ctx.systemPrompt.section({
    name: SIDECHAT_SECTION_NAME,
    order: ctx.systemPrompt.getSectionOrder('PLAN_POLICY') + 2,
    retirement: SIDECHAT_RETIREMENT_TEXT,
    text: context => context.session?.header.origin === 'side' ? SIDECHAT_POLICY_TEXT : '',
  })
  ctx.on('system-prompt/assemble', async (assembly, _context, next) => {
    for (const section of assembly.sections) {
      if (section.name === SIDECHAT_SECTION_NAME) {
        section.replacement = section.text === '' ? SIDECHAT_RETIREMENT_TEXT : ''
      }
    }
    return next()
  })
}
