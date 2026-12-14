/**
 * Check, sign-in, and sign-out of the default tmeet account that the user's terminal shares, as the operations
 * `ctx.cliAccounts` runs.
 */

import type { CliOperationControl } from '@deepseek-ai/dsh-cli-account/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { TencentMeetingAccountState, TencentMeetingCommand, TencentMeetingOperationKind, TencentMeetingPhase } from './types.ts'

const LOGIN_LINK = /^authorize url: (https:\/\/\S+)[ \t]*$/u

type Control = CliOperationControl<TencentMeetingAccountState, TencentMeetingPhase, TencentMeetingCommand>

/**
 * Read the text `auth status` prints; tmeet 1.1.3 has no machine-readable status and exits 0 whether or not a user is
 * signed in. The command reads only the sign-in stored on this computer and sends no request, so `Logged in` does not
 * show that the server still accepts the sign-in. The stored sign-in holds a user name once tmeet 1.1.1 or later has
 * signed in or refreshed its token.
 * @returns the account, or undefined for output this version does not print.
 */
function readStatus(stdout: string): TencentMeetingAccountState | undefined {
  if (/^[ \t]*Not logged in\./mu.test(stdout)) return { state: 'signed-out' }
  if (!/^Logged in$/mu.test(stdout)) return undefined
  if (/^[ \t]*RefreshToken:[ \t]+expired\b/mu.test(stdout)) return { state: 'signed-out' }
  const userName = /^[ \t]*UserName:[ \t]+(\S.*?)[ \t]*$/mu.exec(stdout)?.[1]
  return { state: 'connected', ...userName === undefined ? {} : { userName } }
}

/**
 * Carry out one account operation with tmeet and publish the account each check observes.
 * @param kind - the requested operation.
 * @param control - phase changes, link offers, command runs, and account updates for this operation.
 * @param signal - aborts on cancellation and when the plugin unloads.
 * @returns after the operation finishes.
 * @throws when a command fails, prints an unknown status, or leaves no verified sign-in after a sign-in.
 */
export async function perform(kind: TencentMeetingOperationKind, control: Control, signal: AbortSignal): Promise<void> {
  switch (kind) {
    case 'check':
      await check(control, signal)
      return
    case 'sign-in': return signIn(control, signal)
    case 'sign-out': return signOut(control, signal)
    /* v8 ignore next -- closed operation kind union */
    default: return assertNever(kind)
  }
}

/** Sign in through the CLI's authorization page, then confirm that tmeet stored the new sign-in. */
async function signIn(control: Control, signal: AbortSignal): Promise<void> {
  control.stage('authorizing')
  const login = await control.run('auth-login', ['auth', 'login', '--no-browser'], signal, {
    awaitsUser: true,
    onLine: (stream, line) => {
      const link = stream === 'stdout' ? LOGIN_LINK.exec(line) : null
      if (link !== null) control.offer(link[1] as string)
    },
  })
  if (login.exitCode !== 0) throw new Error(`tencent-meeting: auth login exited with ${String(login.exitCode)}`)
  control.stage('checking')
  if ((await check(control, signal)).state !== 'connected') throw new Error('tencent-meeting: auth login left no verified sign-in')
}

/**
 * Clear the default sign-in, which also signs out the user's own terminal, then check again. `auth logout` is not run
 * for an account that already reads signed out: tmeet deletes a stored sign-in that one of its commands found
 * rejected, and `auth logout` exits 1 when none is stored.
 */
async function signOut(control: Control, signal: AbortSignal): Promise<void> {
  control.stage('signing-out')
  if ((await check(control, signal)).state === 'signed-out') return
  const logout = await control.run('auth-logout', ['auth', 'logout'], signal)
  if (logout.exitCode !== 0) throw new Error(`tencent-meeting: auth logout exited with ${String(logout.exitCode)}`)
  await check(control, signal)
}

/** Read the default account, publish it, and return it. */
async function check(control: Control, signal: AbortSignal): Promise<TencentMeetingAccountState> {
  const result = await control.run('auth-status', ['auth', 'status'], signal)
  const account = result.exitCode === 0 ? readStatus(result.stdout) : undefined
  if (account === undefined) throw new Error(`tencent-meeting: auth status exited with ${String(result.exitCode)} or printed an unknown status`)
  control.publish(account)
  return account
}
