/** Service definition for client commands and decorations of Host commands. */
import { Service, type Context } from '@deepseek-ai/cordis'
import type { CommandResult } from '@deepseek-ai/dsh-commands/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CommandContribution, CommandDecoration, CommandPopup } from '../types.ts'

export type * from '../types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Client commands and Host command decorations for this context. */
    commandUi: CommandUi
  }

  interface Events {
    /**
     * This browser client completed one admitted Host command execution.
     * Other clients receive the durable command nodes but never this local
     * submission acknowledgment.
     * @param sessionId - Session addressed by the local submission.
     * @param name - Executed command name without the leading slash.
     * @param result - Host command result returned to this browser.
     * @mode emit
     */
    'command/executed'(sessionId: SessionId, name: string, result: CommandResult): void
  }
}

/** Each provider owns one registry. Registrations follow the calling plugin's lifetime. */
export abstract class CommandUi extends Service {
  /** Client commands in registration order. */
  protected readonly contributions = new Map<string, CommandContribution>()
  /** Bare-invocation overrides keyed by Host command name. */
  protected readonly decorations = new Map<string, CommandDecoration>()

  /** @param ctx - context of the concrete command provider. */
  constructor(ctx: Context) {
    super(ctx, 'commandUi')
  }

  /**
   * Register one client command. A duplicate name throws before changing the registry.
   * @param contribution - command with its display, availability and invocation rules.
   * @returns a disposer for removing the contribution early.
   */
  register(contribution: CommandContribution): () => void {
    return this.install(this.contributions, contribution, 'contribution')
  }

  /**
   * Decorate one Host command. A duplicate decoration throws before changing the registry.
   * @param decoration - behavior for a bare invocation of the named Host command.
   * @returns a disposer for removing the decoration early.
   */
  decorate(decoration: CommandDecoration): () => void {
    return this.install(this.decorations, decoration, 'decoration')
  }

  private install<T extends CommandContribution | CommandDecoration>(
    entries: Map<string, T>, entry: T, kind: 'contribution' | 'decoration',
  ): () => void {
    const { name } = entry
    const dispose = this.ctx.effect(() => {
      if (entries.has(name)) {
        throw /* plain-error: Two plugins cannot own the same command registration. */ new Error(`ui-commands: duplicate ${kind} for /${name}`)
      }
      entries.set(name, entry)
      return () => { entries.delete(name) }
    }, kind === 'contribution' ? 'command.register()' : 'command.decorate()')
    return () => { void dispose() }
  }

  /**
   * Close a command's open pickers and confirmations without consuming drafts.
   * @param name - command name without the leading slash.
   */
  abstract dismiss(name: string): void

  /**
   * Resolve the command picker for a retained Session.
   * @param actx - retained Session scope.
   * @returns the Session's picker handle, valid for the lifetime of that scope.
   * @throws when the scope no longer belongs to a retained Session generation.
   */
  abstract popupFor(actx: Context): CommandPopup
}

/** Public operations without Cordis instance state, for structural consumers. */
export type CommandUiContract = Pick<CommandUi, 'register' | 'decorate' | 'dismiss' | 'popupFor'>

/** Loading the definition makes the class available; only a concrete provider installs the service. */
export function apply(): void {}
