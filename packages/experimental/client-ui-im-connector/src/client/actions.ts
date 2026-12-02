/** The callbacks the IM bots page and its dialogs act through, over the shared bot model and the outcome notices. */
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  ImBotCreateRequest, ImBotId, ImBotReadinessView, ImBotUpdateRequest, ImBotView, ImProvisionFrame, ImProvisionStart,
} from '../types.ts'
import { failureKey } from './copy.ts'
import type { DispatchChoices, ImBotsModel, ImBotsState, ProvisionRun } from './model.ts'
import type { BotToastSource } from './BotsToast.tsx'

/** One notice of a provisioning run: the page to scan or open and the code it shows. */
export type ProvisionNotice = Extract<ImProvisionFrame, { kind: 'notice' }>

/**
 * Plain callbacks of the page. Saves, secret replacements, removals and switches report their outcome as an app-wide
 * notice and resolve whether they landed; creation and provisioning reject with the failure, which the add dialog
 * shows itself.
 */
export interface BotsActions {
  /**
   * Follow the Host's bot list while the caller shows it.
   * @returns the function that stops watching.
   */
  readonly watch: () => () => void
  /**
   * Follow the Host again after the bot stream failed.
   * @returns settles once the new stream opened.
   */
  readonly refresh: () => Promise<void>
  /**
   * Turn one bot on or off; a failure is reported as a notice.
   * @param id - the bot id.
   * @param enabled - the new state.
   * @returns settles once the outcome is reported.
   */
  readonly setEnabled: (id: ImBotId, enabled: boolean) => Promise<void>
  /**
   * Replace fields of one bot and report the outcome.
   * @param id - the bot id.
   * @param patch - the fields to replace.
   * @returns whether the bot was saved.
   */
  readonly save: (id: ImBotId, patch: ImBotUpdateRequest) => Promise<boolean>
  /**
   * Replace the secret of one bot and report the outcome.
   * @param id - the bot id.
   * @param secret - the new application secret.
   * @returns whether the secret was replaced.
   */
  readonly replaceSecret: (id: ImBotId, secret: string) => Promise<boolean>
  /**
   * Delete one bot and report the outcome.
   * @param id - the bot id.
   * @returns settles once the outcome is reported.
   */
  readonly remove: (id: ImBotId) => Promise<void>
  /**
   * Store a bot from credentials.
   * @param request - the bot's fields and secret.
   * @returns the stored bot.
   * @throws the Remote failure.
   */
  readonly create: (request: ImBotCreateRequest) => Promise<ImBotView>
  /**
   * Start a provisioning run.
   * @param request - the bot's fields.
   * @param onNotice - receives each notice; a later one replaces an earlier one.
   * @returns the run.
   */
  readonly provision: (request: ImProvisionStart, onNotice: (notice: ProvisionNotice) => void) => ProvisionRun
  /**
   * Ask the platform whether one bot's application is ready.
   * @param id - the bot id.
   * @param signal - aborts the inspection.
   * @returns the readiness report.
   * @throws the Remote failure.
   */
  readonly check: (id: ImBotId, signal: AbortSignal) => Promise<ImBotReadinessView>
  /**
   * Read the agent presets and models a dispatcher can use.
   * @returns both lists; a list the Host cannot report is undefined.
   */
  readonly dispatchChoices: () => Promise<DispatchChoices>
}

/** What the page's registration supplies: the shared bot state and the callbacks. */
export interface BotsPageInjected extends BotsActions {
  readonly hooks: { readonly imBots: HostObservable<ImBotsState> }
}

/**
 * Bind the page callbacks to one model and one notice source.
 * @param model - the shared bot model.
 * @param toasts - the outcome notices.
 * @returns the callbacks.
 */
export function botsActions(model: ImBotsModel, toasts: BotToastSource): BotsActions {
  const reported = async (operation: () => Promise<unknown>, success: 'saved' | 'secretReplaced' | 'removed' | undefined,
    failure: 'saveFailed' | 'secretFailed' | 'removeFailed' | 'switchFailed'): Promise<boolean> => {
    try {
      await operation()
    } catch (error) {
      toasts.report({ kind: failure, reason: failureKey(error) })
      return false
    }
    if (success !== undefined) toasts.report({ kind: success })
    return true
  }
  return {
    watch: () => model.watch(),
    refresh: () => model.refresh(),
    setEnabled: async (id, enabled) => { await reported(() => model.update(id, { enabled }), undefined, 'switchFailed') },
    save: (id, patch) => reported(() => model.update(id, patch), 'saved', 'saveFailed'),
    replaceSecret: (id, secret) => reported(() => model.setSecret(id, secret), 'secretReplaced', 'secretFailed'),
    remove: async (id) => { await reported(() => model.remove(id), 'removed', 'removeFailed') },
    create: request => model.create(request),
    provision: (request, onNotice) => model.provision(request, onNotice),
    check: (id, signal) => model.check(id, signal),
    dispatchChoices: () => model.dispatchChoices(),
  }
}
