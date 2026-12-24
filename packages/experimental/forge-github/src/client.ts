/** Host check and `gh` access shared by the GitHub provider and its domain classes. */

import type { ForgeFailure } from '@deepseek-ai/dsh-experimental-forge'
import type { GraphqlReader } from './commits.ts'
import { GhMissingError, GhOutputLimitError, GhTimeoutError, GhUnavailableError, graphqlCall } from './gh.ts'
import type { GhOutput, GhRunner } from './gh.ts'
import { hasGraphqlFields } from './graphql.ts'
import { sendMutation } from './mutation.ts'
import type { GraphqlWriter } from './mutation.ts'

/** Wording of `gh` and GitHub for a missing or rejected credential. */
export const AUTHENTICATION = /gh auth login|authentication|bad credentials|HTTP 401/i

/** GitHub's wording of a primary or secondary rate limit refusal, in a GraphQL error or a REST error body. */
const RATE_LIMIT = /\brate limit\b/i

/** HTTP status GitHub answers when a client sends requests too quickly. */
const TOO_MANY_REQUESTS = '429'

/** Status code `gh api` appends to the message of a failed request. */
const HTTP_STATUS = /\(HTTP (\d{3})\)/

/**
 * GitHub's error code for an answer over its size limits, such as a file over
 * the contents API limit: `gh api` returns it in the JSON error body.
 */
const TOO_LARGE = /\btoo_large\b/

/** HTTP status GitHub answers when it refuses to render a diff over its limits. */
const NOT_ACCEPTABLE = '406'

/** Host check and `gh` access that the GitHub provider and its domain classes share. */
export class GitHubClient {
  /** Lowercase host names the provider serves. */
  readonly hosts: readonly string[]
  private readonly served: ReadonlySet<string>

  /**
   * @param gh - runner that executes `gh` on the host.
   * @param hosts - host names the provider serves, such as `github.com` and Enterprise hosts.
   */
  constructor(readonly gh: GhRunner, hosts: readonly string[]) {
    this.hosts = [...new Set(hosts.map(host => host.toLowerCase()))]
    this.served = new Set(this.hosts)
  }

  /**
   * Whether the provider serves a host a URL names.
   * @param host - host name as the URL parser returned it.
   * @returns whether `host` is one of {@link GitHubClient.hosts}.
   */
  serves(host: string): boolean {
    return this.served.has(host)
  }

  /**
   * The failure of a host this provider does not serve.
   * @param host - host a call names, in any case.
   * @returns an `unavailable` failure, or undefined when the provider serves `host`.
   */
  hostFailure(host: string): ForgeFailure | undefined {
    return this.served.has(host.toLowerCase()) ? undefined : {
      code: 'unavailable', message: `forge-github: host ${JSON.stringify(host)} is not configured`,
    }
  }

  /**
   * Run one reading `gh` command, with `input` on its standard input when given, returning its output. A refusal, a
   * `gh` that cannot start, output over `maxOutputBytes`, and a run past `timeoutMs` become failures.
   * @param args - `gh` arguments.
   * @param signal - cancellation of the read.
   * @param input - text for the command's standard input.
   * @returns the command's standard output, or why it produced none.
   */
  async read(args: readonly string[], signal: AbortSignal, input?: string): Promise<string | ForgeFailure> {
    const output = await this.readOutput(args, signal, input)
    if ('code' in output) return output
    if (output.exitCode === 0) return output.stdout
    const { message, status } = refusal(output)
    if (AUTHENTICATION.test(output.stderr)) return { code: 'unauthenticated', message }
    if (status === NOT_ACCEPTABLE || TOO_LARGE.test(output.stderr) || TOO_LARGE.test(output.stdout)) return { code: 'too-large', message }
    if (status === TOO_MANY_REQUESTS || RATE_LIMIT.test(message)) return { code: 'rate-limited', message }
    return { code: status === '404' || /could not resolve to a pullrequest/i.test(output.stderr) ? 'not-found' : 'unavailable', message }
  }

  /**
   * Run one reading `gh` command and return its output whatever its exit code. A `gh` that cannot start, output over
   * `maxOutputBytes`, and a run past `timeoutMs` become failures; every other rejection, cancellation included, passes
   * on.
   * @param args - `gh` arguments.
   * @param signal - cancellation of the read.
   * @param input - text for the command's standard input.
   * @returns the command's output, or why the command produced none.
   */
  async readOutput(args: readonly string[], signal: AbortSignal, input?: string): Promise<GhOutput | ForgeFailure> {
    let output: GhOutput | GhUnavailableError
    try {
      output = await this.attempt(args, signal, input)
    } catch (error) {
      if (error instanceof GhOutputLimitError) return { code: 'too-large', message: error.message }
      if (error instanceof GhTimeoutError) return { code: 'unavailable', message: error.message }
      throw error
    }
    return output instanceof GhUnavailableError ? startFailure(output) : output
  }

  /** Run one GraphQL request; a refusal, a body that is not GraphQL, and GraphQL errors become failures. */
  readonly graphql: GraphqlReader = async (host, query, variables, signal) => {
    const { args, input } = graphqlCall(host, query, variables)
    const output = await this.read(args, signal, input)
    if (typeof output !== 'string') return { ok: false, failure: output }
    const body = parseJson(output)
    if (!hasGraphqlFields(body)) return { ok: false, failure: { code: 'unavailable', message: 'unexpected GitHub response' } }
    const errors = graphqlErrors(body)
    if (errors.length > 0) return { ok: false, failure: responseFailure({ exitCode: 0, stdout: output, stderr: '' }, errors[0]) }
    return { ok: true, body }
  }

  /**
   * Run one GraphQL mutation through {@link sendMutation}, which never retries it: a refusal or a `gh` that cannot
   * start is `failed`, and an answer that does not confirm the outcome is `unknown`.
   */
  readonly mutate: GraphqlWriter = async (host, mutation, signal) => {
    const sent = await sendMutation(this.gh, host, mutation, signal)
    return sent.ok ? undefined : { code: sent.code, message: sent.message }
  }

  /**
   * Run one `gh` command; a `gh` that cannot start resolves to its error, and every other rejection passes on.
   * @param args - `gh` arguments.
   * @param signal - cancellation of the run.
   * @param input - text for the command's standard input.
   * @returns the command's output, or the error of a `gh` that could not start.
   */
  async attempt(args: readonly string[], signal: AbortSignal, input?: string): Promise<GhOutput | GhUnavailableError> {
    try {
      return await this.gh(args, signal, input)
    } catch (error) {
      if (error instanceof GhUnavailableError) return error
      throw error
    }
  }
}

/**
 * Report a `gh` that did not start.
 * @param error - what the runner threw.
 * @returns `tool-missing` when no executable was found, else `unavailable`.
 */
export function startFailure(error: GhUnavailableError): ForgeFailure {
  return { code: error instanceof GhMissingError ? 'tool-missing' : 'unavailable', message: error.message }
}

/**
 * Why `gh` refused.
 * @param output - output of a `gh` run that exited with a failure.
 * @returns GitHub's message, else the first diagnostic line, with the HTTP status the diagnostics name.
 */
export function refusal(output: GhOutput): { readonly message: string; readonly status: string | undefined } {
  return {
    message: hostMessage(output.stdout) ?? firstLine(output.stderr) ?? `gh exited with ${output.exitCode}`,
    status: HTTP_STATUS.exec(output.stderr)?.[1],
  }
}

/** The `message` of the JSON error body `gh api` prints for a failed request. */
function hostMessage(stdout: string): string | undefined {
  const body = parseJson(stdout)
  if (typeof body !== 'object' || body === null || !('message' in body) || typeof body.message !== 'string') return undefined
  return body.message.trim().length > 0 ? body.message : undefined
}

/**
 * Classify a GraphQL answer that carries no data.
 * @param output - output of the `gh` run.
 * @param body - parsed standard output, or one GraphQL error of it.
 * @returns `unauthenticated`, `rate-limited`, or `unavailable`, with the first diagnostic line as the message.
 */
export function responseFailure(output: GhOutput, body: unknown): ForgeFailure {
  const detail = typeof body === 'object' && body !== null && 'message' in body && typeof body.message === 'string'
    ? firstLine(body.message) : undefined
  const message = firstLine(output.stderr) ?? detail
    ?? (output.exitCode === 0 ? 'unexpected GitHub response' : `gh exited with ${output.exitCode}`)
  const limited = typeof body === 'object' && body !== null && 'type' in body && body.type === 'RATE_LIMITED'
  if (AUTHENTICATION.test(message)) return { code: 'unauthenticated', message }
  return { code: limited || RATE_LIMIT.test(message) ? 'rate-limited' : 'unavailable', message }
}

/**
 * The errors of a GraphQL answer.
 * @param body - parsed standard output of a `gh api graphql` run.
 * @returns the entries of its `errors` list, or none when it names no list.
 */
export function graphqlErrors(body: unknown): readonly unknown[] {
  return typeof body === 'object' && body !== null && 'errors' in body && Array.isArray(body.errors) ? body.errors : []
}

/**
 * Parse `gh` output as JSON.
 * @param text - standard output of a `gh` run.
 * @returns the parsed value, or undefined when the text is not JSON.
 */
export function parseJson(text: string): unknown {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    void error // gh prints diagnostics instead of JSON when a request fails before GitHub answers.
    return undefined
  }
  return value
}

/**
 * The first line of a text that holds more than whitespace.
 * @param text - `gh` diagnostics or a message.
 * @returns the trimmed line, or undefined when every line is blank.
 */
export function firstLine(text: string): string | undefined {
  return text.split('\n').map(line => line.trim()).find(line => line.length > 0)
}
