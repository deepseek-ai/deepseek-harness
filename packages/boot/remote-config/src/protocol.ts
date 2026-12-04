/** Validated remote configuration and conservative local feature defaults. */
import { z } from 'zod'

/** Known feature values; unknown server fields are deliberately ignored. */
export const featuresSchema = z.object({
  recommended_update_channel: z.enum(['stable', 'develop', 'nightly']).optional(),
  auto_enable_experimental_plugins: z.boolean().default(false),
}).readonly()

/** Version one is the only accepted wire protocol. */
export const configurationSchema = z.object({
  schema_version: z.literal(1),
  revision: z.string().min(1).max(256),
  features: featuresSchema,
}).readonly()

/** Parsed configuration whose feature values do not themselves perform any action. */
export type Configuration = z.infer<typeof configurationSchema>
/** Feature defaults apply only when no valid configuration is available. */
export const DEFAULT_FEATURES = featuresSchema.parse({})

/** Immutable current values and their source. */
export interface RemoteConfigSnapshot {
  readonly source: 'default' | 'cache' | 'remote'
  readonly configuration: Configuration | undefined
  readonly features: z.infer<typeof featuresSchema>
  /** Epoch milliseconds of the latest successful fetch, or the saved fetch time on cache restore. Undefined for defaults. */
  readonly lastSuccessAt: number | undefined
}
