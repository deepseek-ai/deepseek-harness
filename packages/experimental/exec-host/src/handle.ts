/** Provider-owned identifiers for registered execution hosts. */
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'

/** Stable provider-owned registry key; display names do not identify an execution host. */
export type ExecHostHandle = Branded<'ExecHostHandle'>

/**
 * Admit a non-empty provider identifier without interpreting its format.
 * @param value - stable identifier chosen by the provider.
 * @returns the branded registry key.
 */
export function ExecHostHandle(value: string): ExecHostHandle {
  return brandString<ExecHostHandle>(z.string().min(1).parse(value))
}
