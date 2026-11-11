/** Parse the reviewer's answer: one JSON verdict line per reviewed call at the end of its text. */
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { PendingCall } from './request.ts'
import type { AutoReviewCallVerdict, AutoReviewRisk, AutoReviewUserApproval } from './types.ts'

/** Failure code for an answer that is not a valid verdict. */
export const INVALID_VERDICT = 'INVALID_VERDICT'

/** The reviewer answered, but not with a valid verdict for every call. */
export class InvalidVerdictError extends HarnessError {
  /** @param message - what was wrong with the answer. */
  constructor(message: string) {
    super(message, INVALID_VERDICT)
    this.name = 'InvalidVerdictError'
  }
}

const FIELDS: ReadonlySet<string> = new Set(['index', 'risk', 'userApproval', 'rationale', 'outcome'])
const RISKS: ReadonlySet<string> = new Set(['low', 'medium', 'high'])
const APPROVALS: ReadonlySet<string> = new Set(['direct', 'indirect', 'forbidden'])

/** Whether a parsed value is a plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Take the JSON object that ends `text`: the latest `{` from which the rest of
 * the text parses as one object.
 * @returns the object and where it starts, or undefined.
 */
function trailingObject(text: string): { readonly value: Record<string, unknown>; readonly start: number } | undefined {
  if (!text.endsWith('}')) return undefined
  for (let start = text.lastIndexOf('{'); start >= 0; start = start === 0 ? -1 : text.lastIndexOf('{', start - 1)) {
    let value: unknown
    try {
      value = JSON.parse(text.slice(start))
    } catch {
      // A brace inside a string or prose; keep looking further back.
      continue
    }
    if (isRecord(value) && Object.hasOwn(value, 'index')) return { value, start }
  }
  return undefined
}

/** A validated verdict line and the call number it names. */
interface VerdictLine {
  readonly number: number
  readonly verdict: AutoReviewCallVerdict
}

/** Validate one verdict line against the pending calls. */
function verdictLine(value: Record<string, unknown>, calls: readonly PendingCall[]): VerdictLine {
  for (const key of Object.keys(value)) {
    if (!FIELDS.has(key)) throw new InvalidVerdictError(`a verdict line has the unknown field ${JSON.stringify(key)}`)
  }
  const { index, risk, outcome } = value
  const call = calls.find(pending => pending.number === index)
  if (typeof index !== 'number' || call === undefined) {
    throw new InvalidVerdictError(`a verdict line has an invalid index ${JSON.stringify(index)}`)
  }
  if (typeof risk !== 'string' || !RISKS.has(risk)) throw new InvalidVerdictError(`call ${index} has an invalid risk`)
  if (outcome !== 'allow' && outcome !== 'deny') throw new InvalidVerdictError(`call ${index} has an invalid outcome`)
  const rawApproval = value['userApproval']
  // Omission and the string "null" both mean not mentioned.
  if (rawApproval !== undefined && rawApproval !== null && rawApproval !== 'null'
    && (typeof rawApproval !== 'string' || !APPROVALS.has(rawApproval))) {
    throw new InvalidVerdictError(`call ${index} has an invalid userApproval`)
  }
  const userApproval = (rawApproval === undefined || rawApproval === 'null' ? null : rawApproval) as AutoReviewUserApproval
  const rawRationale = value['rationale']
  if (rawRationale !== undefined && rawRationale !== null && typeof rawRationale !== 'string') {
    throw new InvalidVerdictError(`call ${index} has an invalid rationale`)
  }
  const rationale = typeof rawRationale === 'string' && rawRationale.trim() !== '' ? rawRationale.trim() : undefined
  if (rationale === undefined && (outcome === 'deny' || risk === 'high')) {
    throw new InvalidVerdictError(`call ${index} needs a rationale`)
  }
  if (userApproval === 'forbidden' && outcome === 'allow') {
    throw new InvalidVerdictError(`call ${index} is forbidden but allowed`)
  }
  return {
    number: index,
    verdict: {
      callId: call.callId,
      name: call.name,
      risk: risk as AutoReviewRisk,
      userApproval,
      ...rationale === undefined ? {} : { rationale },
      outcome,
    },
  }
}

/**
 * Parse one answer. After surrounding whitespace and a closing code fence are
 * removed, the answer must end with exactly one object per call, separated
 * only by whitespace; any text may precede the first object.
 * @param text - the reviewer's final text.
 * @param calls - the reviewed calls, in response order, with the numbers the request shows.
 * @returns one verdict per call, in response order.
 * @throws {InvalidVerdictError} when the answer is not a valid verdict.
 */
export function parseVerdict(text: string, calls: readonly PendingCall[]): AutoReviewCallVerdict[] {
  let rest = text.trim()
  if (rest.endsWith('```')) rest = rest.slice(0, -3).trimEnd()
  const found: VerdictLine[] = []
  for (let line = 0; line < calls.length; line++) {
    const object = trailingObject(rest)
    if (object === undefined) {
      throw new InvalidVerdictError(found.length === 0
        ? 'the answer does not end with JSON verdict lines'
        : `the answer has ${found.length} verdict lines for ${calls.length} calls`)
    }
    found.push(verdictLine(object.value, calls))
    rest = rest.slice(0, object.start).trimEnd()
  }
  const verdicts: AutoReviewCallVerdict[] = []
  for (const call of calls) {
    const matches = found.filter(line => line.number === call.number)
    const [match] = matches
    if (match === undefined || matches.length !== 1) throw new InvalidVerdictError(`call ${call.number} needs exactly one verdict line`)
    verdicts.push(match.verdict)
  }
  return verdicts
}
