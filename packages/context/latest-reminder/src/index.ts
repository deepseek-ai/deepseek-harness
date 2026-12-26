/**
 * Opt-in user metadata in the DeepSeek chat application's reminder format.
 * Each step that admits user input adds one durable, source-attributed line
 * with the date, weekday, platform, and language.
 *
 * @module @deepseek-ai/dsh-latest-reminder
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage, HarnessError } from '@deepseek-ai/dsh-llm'
import type { ContextFormed, UserMessage } from '@deepseek-ai/dsh-llm'
import { REMINDER_LANGUAGES, reminderLanguage, renderReminder } from './reminder.ts'
import type { ReminderLanguage } from './reminder.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    /**
     * One reminder line appended behind the user input it describes.
     * @persistenceAttribution
     */
    'latest-reminder': { kind: 'latest-reminder' } & ContextFormed
  }
}

export type { ReminderLanguage } from './reminder.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'latest-reminder'

/** The agent registry that owns pre-step processing. */
export const inject = ['agents']

/** Reminder language and fallback zone. Invalid values fail plugin load. */
export interface Config {
  /** Language of the weekday and language segments. Omit to use the Host process language, or English when it has no entry. */
  language?: ReminderLanguage
  /** Zone of the date when the user input reports no browser zone. Omit to use the process zone. */
  timeZone?: string
}

/** Schemastery validation for {@link Config}. */
export const Config: z<Config> = z.object({
  language: z.union([...REMINDER_LANGUAGES]),
  timeZone: z.string(),
})

/** The browser zone a person's message reported, when it reported one. */
function reportedTimeZone(message: UserMessage): string | undefined {
  const source = message.source
  return 'clientTimeZone' in source && typeof source.clientTimeZone === 'string' ? source.clientTimeZone : undefined
}

/** One reminder line as the durable user-role message the Session records. */
function reminderMessage(text: string): UserMessage {
  return createUserMessage({
    // Every segment is a digit group or a fixed vocabulary entry, so the body cannot close the frame.
    content: [{ type: 'text', text: `<system-reminder>\n${text}\n</system-reminder>` }],
    source: { kind: name, form: 'snapshot', sections: [{ name, text }] },
  })
}

/**
 * Register a prepended pre-step listener for the lifetime of `ctx`.
 * A step whose entering messages include a person's message receives one
 * reminder behind them; tool-result steps and steps without such a message receive none.
 * @param ctx - plugin context; the listener is disposed with it.
 * @param config - reminder language and fallback zone.
 * @throws a `HarnessError` with code `LATEST_REMINDER_INVALID_CONFIG` when the configured zone is not an IANA zone the platform accepts.
 */
export function apply(ctx: Context, config: Config): void {
  const host = new Intl.DateTimeFormat().resolvedOptions()
  const language = config.language ?? reminderLanguage(host.locale)
  const fallbackTimeZone = config.timeZone ?? host.timeZone
  try {
    renderReminder(0, fallbackTimeZone, language)
  } catch (error: unknown) {
    throw new HarnessError(
      `latest-reminder: invalid IANA timeZone ${JSON.stringify(fallbackTimeZone)}`,
      'LATEST_REMINDER_INVALID_CONFIG',
      { cause: error },
    )
  }

  ctx.on('agent/pre-step', async ({ signal }, next): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    const input = decision.messages.findLast(message => message.source.kind === 'user')
    if (input === undefined) return decision
    const reminder = reminderMessage(renderReminder(Date.now(), reportedTimeZone(input) ?? fallbackTimeZone, language))
    return { ...decision, messages: decision.messages.concat(reminder) }
  }, { prepend: true })
}
