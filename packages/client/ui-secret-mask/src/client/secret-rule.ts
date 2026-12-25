/**
 * The `secret` UserText rule. A value is recognized by its published format
 * alone: provider key and token prefixes, JSON Web Tokens, private key blocks,
 * and the password of an address that carries credentials. Free-form passwords
 * and `name=value` assignments have no such format and stay plain. The formats
 * and the scanner come from `@deepseek-ai/dsh-util-text-secrets`; the display
 * forms live in [credential-masks.ts](./credential-masks.ts).
 */
import type { UserTextRule } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { CredentialScanner } from '@deepseek-ai/dsh-util-text-secrets'
import { CredentialMasks } from './credential-masks.ts'

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface UserTextDataMap {
    /** One recognized credential range. */
    secret: {
      /** Display form of the original range; line breaks stay in place. */
      readonly masked: string
    }
  }
}

/**
 * Create the credential matcher. Each instance owns a scanner whose memo holds
 * the last queried text until a query for another text, and allocates nothing
 * before it returns a node.
 * @returns the `secret` rule; it reads no Facts, so Facts changes never invalidate its queries.
 */
export function createSecretRule(): UserTextRule<'secret'> {
  const scanner = new CredentialScanner()
  const masks = new CredentialMasks()
  return {
    id: 'secret',
    // Same-start ties with other rules draw the credential masked.
    order: 0,
    match: (text, from) => {
      if (!scanner.find(text, from)) return undefined
      const { start, end } = scanner
      // Only a range without a private key block holds just prefixed-format characters.
      return { id: 'secret', start, end, data: { masked: masks.masked(text, scanner.kind, !scanner.privateKey, start, end) } }
    },
  }
}
