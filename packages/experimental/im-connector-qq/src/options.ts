/**
 * Platform options of one QQ connector bot. The rest of the adapter configuration keeps its defaults.
 */
import z from '@deepseek-ai/schemastery'

/** Platform options of one QQ connector bot. */
export interface QqBotOptions {
  /** Talk to the sandbox REST host. */
  sandbox: boolean
  /** Send markdown messages (`msg_type: 2`); the application needs the markdown permission. */
  markdown: boolean
  /** Send custom keyboards with markdown messages; the application needs the keyboard permission. */
  keyboard: boolean
  /** Stream C2C replies; desktop QQNT clients cannot display streamed messages. */
  stream: boolean
}

/** Schema of {@link QqBotOptions}. */
export const QqBotOptions: z<Record<string, unknown>, QqBotOptions> = z.object({
  sandbox: z.boolean().default(false),
  markdown: z.boolean().default(false),
  keyboard: z.boolean().default(false),
  stream: z.boolean().default(false),
})
