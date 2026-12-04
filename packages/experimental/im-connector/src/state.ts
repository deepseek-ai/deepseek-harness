/** The `im_connector` storage domain: one record per bot. Secrets are credential records, never stored here. */
import { z } from 'zod'
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import type { ImBot, ImBotId } from './types.ts'

/** Stored text of a bot id: the brand is re-applied at the read boundary. */
const storedBotId = z.string().transform((value): ImBotId => value as ImBotId)

/** Stored dispatcher session of a bot: kept as the JSON its owner wrote, resolved by the IM host when provided. */
const dispatchSchema = z.object({
  agentPreset: z.string(), provider: z.string(), model: z.string(), cwd: z.string(),
  output: z.exactOptional(z.string()), delivery: z.exactOptional(z.enum(['steer', 'followup', 'inject'])),
  prompt: z.exactOptional(z.string()),
  restrict: z.exactOptional(z.object({
    allow: z.exactOptional(z.array(z.string())), deny: z.exactOptional(z.array(z.string())),
  })),
})

const botSchema = z.object({
  id: storedBotId,
  platform: z.string(),
  label: z.string(),
  appId: z.string(),
  satoriId: z.string(),
  options: z.record(z.string(), z.unknown()),
  owner: z.exactOptional(z.string()),
  enabled: z.boolean(),
  access: z.object({
    chats: z.array(z.string()), users: z.array(z.string()), writable: z.boolean(),
    dispatch: z.exactOptional(dispatchSchema),
  }),
  createdAt: z.number(),
  updatedAt: z.number(),
})

/** The `im_connector` storage domain. */
export const connectorDomain = defineDomain({
  name: 'im_connector', version: 1,
  tables: {
    bots: domainTable<ImBotId, ImBot>(botSchema),
  },
})

/** Open connector domain. */
export type ConnectorDomain = Domain<typeof connectorDomain>
