/** Generate Windows native admission from the shared CUA operation definitions. */
import { readFile, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { nativeProtocol } from '@deepseek-ai/dsh-cua/native-schema'

const path = new URL('protocol.schema.json', import.meta.url)
const content = nativeProtocol({}, [
  z.object({ method: z.literal('takeWindowActivity'), params: z.object({ appHandle: z.string(),
    observations: z.record(z.string().regex(/^[1-9][0-9]{0,19}$/), z.string().regex(/^[0-9]{1,20}$/)) }).strict() }).strict(),
  ...['takeDesktopActivity', 'clearWindowActivity'].map(method =>
    z.object({ method: z.literal(method), params: z.object({}).strict() }).strict()),
]).json
if (process.argv.includes('--check')) {
  if (await readFile(path, 'utf8') !== content) throw new Error('Stale Windows CUA native request schema')
} else await writeFile(path, content)
