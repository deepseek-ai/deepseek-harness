/** An independent consumer writes a collected snapshot without a session or authentication service. */
import { writeFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-device-info/types'

export const inject = ['deviceInfo']

/** @param ctx - Loader scope with the collection service. */
export async function apply(ctx: Context): Promise<void> {
  const result = await ctx.deviceInfo.collect(new AbortController().signal)
  await writeFile('device-info.json', JSON.stringify(result))
}
