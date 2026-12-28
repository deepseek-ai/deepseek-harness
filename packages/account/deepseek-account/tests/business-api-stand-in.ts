/** An account service stand-in for the packages that call a business API through `ctx.deepseekAccount`. */
import { parseAccountApiResponse } from '../src/api-response.ts'
import type { DeepSeekAccount } from '../src/index.ts'
import type { AccountBizApiDomain, AccountClientMetadata } from '../src/types.ts'

/** The stand-in account sign-in: one token at a time, withdrawn when it is removed or replaced. */
export interface BusinessApiAccount {
  /** The account service stand-in; it authorizes requests to `origin` and parses responses as the service does. */
  readonly service: Pick<DeepSeekAccount, 'authorize' | 'parseApiResponse'>
  /** Every authorization the stand-in was asked for, in order. */
  readonly asked: Array<{ domain: AccountBizApiDomain; path: string; client: AccountClientMetadata }>
  /** Tokens whose rejection the stand-in was told of, in order. */
  readonly rejected: string[]
  /** Store a sign-in, replacing the current one. */
  signIn(token?: string): void
  /** Remove the sign-in. */
  signOut(): void
}

/**
 * An account service authorizing business API requests as the real one does: the token header, the language of the
 * requesting UI, a signal that aborts when the sign-in is removed or replaced, and a rejection that removes the
 * sign-in while it still is the rejected one. Responses are parsed by the service's own parser.
 * @param origin - origin of the business API.
 * @returns the stand-in and the controls of its sign-in.
 */
export function businessApiAccount(origin: string): BusinessApiAccount {
  let token: string | undefined
  let lifetime = new AbortController()
  const asked: BusinessApiAccount['asked'] = []
  const rejected: string[] = []
  const replace = (next: string | undefined): void => {
    lifetime.abort()
    lifetime = new AbortController()
    token = next
  }
  return {
    asked, rejected,
    signIn: (next = 'test-account-token') => { replace(next) },
    signOut: () => { replace(undefined) },
    service: {
      authorize: async (domain, path, client) => {
        asked.push({ domain, path, client })
        const current = token
        if (current === undefined) return undefined
        return {
          endpoint: `${origin}${path}`,
          headers: { 'x-dsh-auth-token': current, 'x-client-locale': client.locale },
          revoked: lifetime.signal,
          reject: async () => {
            rejected.push(current)
            if (token === current) replace(undefined)
          },
        }
      },
      parseApiResponse: parseAccountApiResponse,
    },
  }
}
