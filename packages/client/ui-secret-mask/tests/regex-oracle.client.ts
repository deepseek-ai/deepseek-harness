/**
 * The display forms as regular-expression replacements: an equivalence oracle
 * for the masks this package draws, not product code. The ranges come from the
 * scanner of `dsh-util-text-secrets`, whose own suite compares them with the
 * format expressions.
 */
import type { UserTextRule } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { CredentialScanner, type CredentialKind } from '@deepseek-ai/dsh-util-text-secrets'
import type {} from '../src/client/secret-rule.ts'

const MASK = '*'
/** Leading characters of a prefixed key left readable: the provider prefix and little else. */
const VISIBLE_PREFIX = 8

const maskRun = (value: string): string => value.replace(/[^\r\n]/gu, MASK)
/** Every prefixed format matches more than `VISIBLE_PREFIX` characters. */
const maskAfterPrefix = (value: string): string =>
  value.slice(0, VISIBLE_PREFIX) + maskRun(value.slice(VISIBLE_PREFIX))
/**
 * Keeps the `BEGIN` line, the `END` line when present, and every line break.
 * A block written on one line has no line to keep and is masked whole.
 */
const maskKeyBlock = (value: string): string => {
  const bodyStart = value.indexOf('\n') + 1
  const end = value.lastIndexOf('\n-----END')
  const bodyEnd = end < bodyStart ? value.length : end
  return value.slice(0, bodyStart) + maskRun(value.slice(bodyStart, bodyEnd)) + value.slice(bodyEnd)
}

/** The display form of a range, chosen by the format of its earliest candidate. */
const MASKS: Readonly<Record<CredentialKind, (value: string) => string>> = {
  'private-key': maskKeyBlock,
  'address-password': maskRun,
  'prefixed-key': maskAfterPrefix,
}

/**
 * Return the nearest credential at or after `from`, drawn masked. Overlapping matches of any
 * format join the earliest one and take its mask, so no credential is drawn half masked.
 * Reads no Facts, so Facts changes never invalidate its queries.
 */
const scanner = new CredentialScanner()

export const regexSecretRule: UserTextRule<'secret'> = {
  id: 'secret',
  order: 0,
  match(text, from) {
    if (!scanner.find(text, from)) return undefined
    const { start, end } = scanner
    return { id: 'secret', start, end, data: { masked: MASKS[scanner.kind](text.slice(start, end)) } }
  },
}
