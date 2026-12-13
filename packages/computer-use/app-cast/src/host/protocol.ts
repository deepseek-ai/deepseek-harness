/** Validation of native helper control messages; pixels never enter this protocol. */
import { RemoteError, type RemoteErrorDetailsMap } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'

/** Complete helper output; malformed messages terminate the helper. */
export const messageSchema = z.union([
  z.object({ event: z.literal('ready'), protocol: z.literal(1) }),
  z.object({ event: z.literal('ended'), cast: z.string(), reason: z.enum(['window-closed', 'stopped', 'channel-closed', 'error']), message: z.string().optional() }),
  z.object({ event: z.literal('resized'), cast: z.string(), width: z.number().positive(), height: z.number().positive() }),
  z.object({ id: z.string(), ok: z.literal(true), result: z.record(z.string(), z.unknown()) }),
  z.object({ id: z.string(), ok: z.literal(false), error: z.object({
    code: z.enum(['permission-denied', 'window-not-found', 'cancelled', 'busy', 'invalid-request', 'native-error']), message: z.string(),
  }) }),
])
/** A transient may disappear before the helper can read its offset from the selected document. */
export const presentationSchema = z.object({
  windowId: z.string().min(1).nullable(),
  offset: z.object({ x: z.number(), y: z.number() }).optional(),
})
/** Document selected for one window access, with its offset when the target is a transient. */
export type Presentation = z.infer<typeof presentationSchema>
/** Display metadata that the helper reads from the operating system after a capture starts. */
export const startResultSchema = z.object({
  title: z.string(), width: z.number().positive(), height: z.number().positive(),
})
/** Native failure category safe for Remote delivery. */
export class HelperError extends RemoteError<'appCast/native'> {
  /** @param code Native failure category. @param message Credential-free diagnostic. */
  constructor(code: RemoteErrorDetailsMap['appCast/native']['code'], message: string) { super('appCast/native', message, { code }) }
}
