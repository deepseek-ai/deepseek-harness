/**
 * The recognized formats as backtracking regular expressions: an equivalence oracle for the
 * prefix-pruned scanner, not product code. It joins every overlapping match, including later
 * matches of the same format.
 */
import type { CredentialKind } from '../src/index.ts'

/** One range the oracle reports, with the fields `CredentialScanner` records. */
export interface OracleRange {
  readonly start: number
  readonly end: number
  readonly kind: CredentialKind
  readonly privateKey: boolean
}

interface Format {
  /** Global pattern whose whole match is the credential. */
  readonly pattern: RegExp
  readonly kind: CredentialKind
}

/** Credentials whose published format starts with a fixed prefix. */
const PREFIXED: readonly RegExp[] = [
  // Model services: `sk-` keys carry at least one digit, which hyphenated identifiers rarely do.
  // The bounded lookahead keeps a long run of digit-free `sk-` repeats linear.
  /\bsk-(?=[A-Za-z0-9_-]{0,255}\d)[A-Za-z0-9_-]{20,}/gu,
  /\bAIza[A-Za-z0-9_-]{35}/gu,
  // Code hosting and package registries.
  /\bgh[pousr]_[A-Za-z0-9]{36,}/gu,
  /\bgithub_pat_[A-Za-z0-9_]{22,}/gu,
  /\bglpat-[A-Za-z0-9_-]{20,}/gu,
  /\bnpm_[A-Za-z0-9]{36,}/gu,
  /\bhf_[A-Za-z0-9]{30,}/gu,
  // Cloud access key IDs.
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/gu,
  /\bLTAI[A-Za-z0-9]{12,20}\b/gu,
  /\bAKID[A-Za-z0-9]{28,36}\b/gu,
  // Collaboration and payment services.
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/gu,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/gu,
  /\bwhsec_[A-Za-z0-9]{24,}/gu,
  // JSON Web Tokens. The header bound keeps a long run of `eyJ` repeats linear.
  /\beyJ[A-Za-z0-9_-]{8,2048}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/gu,
]

/** Same-start matches resolve in this order, so a token used as an address password is reported as the password. */
const FORMATS: readonly Format[] = [
  {
    pattern: /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|$)/gu,
    kind: 'private-key',
  },
  // The lookbehind starts the match at the password, so a query from inside the address finds the same candidate.
  // The user name may be empty, and neither part crosses `?` or `#`, where the authority ends.
  { pattern: /(?<=\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s/:@?#]{0,256}:)[^\s/@?#]+(?=@)/gu, kind: 'address-password' },
  ...PREFIXED.map((pattern): Format => ({ pattern, kind: 'prefixed-key' })),
]

interface Hit {
  readonly start: number
  readonly end: number
}

function find(regex: RegExp, text: string, from: number): Hit | undefined {
  regex.lastIndex = from
  const match = regex.exec(text)
  return match === null ? undefined : { start: match.index, end: match.index + match[0].length }
}

/**
 * The nearest credential at or after `from`. Overlapping matches of any format join the earliest
 * one, whose format names the range; a private key block among them marks it.
 * @param text - the complete text.
 * @param from - the query offset.
 * @returns the range, or undefined when no credential starts at or after `from`.
 */
export function regexCredentialAt(text: string, from: number): OracleRange | undefined {
  const scans = FORMATS.map((format) => {
    const regex = new RegExp(format.pattern)
    return { format, regex, hit: find(regex, text, from) }
  })
  let first: { readonly format: Format; readonly hit: Hit } | undefined
  for (const { format, hit } of scans) {
    // The strict comparison keeps the earlier format at an equal start.
    if (hit !== undefined && (first === undefined || hit.start < first.hit.start)) first = { format, hit }
  }
  if (first === undefined) return undefined
  const { start } = first.hit
  let end = first.hit.end
  let privateKey = false
  for (let grown = true; grown;) {
    grown = false
    for (const scan of scans) {
      while (scan.hit !== undefined && scan.hit.start < end) {
        if (scan.format.kind === 'private-key') privateKey = true
        if (scan.hit.end > end) {
          end = scan.hit.end
          grown = true
        }
        // Overlapping matches of one format join as well, so a key that starts inside another is reported whole.
        scan.hit = find(scan.regex, text, scan.hit.start + 1)
      }
    }
  }
  return { start, end, kind: first.format.kind, privateKey }
}
