/** Session-scoped input triggers and the source registry shared by client plugins. */
import type { Context } from '@deepseek-ai/cordis'
import { InputTriggerService } from './service.ts'

export { InputTriggerService } from './service.ts'
export { InputTriggerController } from './controller.ts'
export type { InputTriggerControllerDeps, SourceRoster } from './controller.ts'
export type {
  ArbitrateKey, ArbitrateOutcome, BeginCommandRequest, CandidateRequest, ClientSessionContext,
  CommandClaim, ConsumeTokenRequest, HeaderRequest, InsertReferenceRequest, InsertTextRequest, PickAction, PickOutcome, PickVia,
  ReferenceCodec, ReferenceInsert, InputTriggerCandidate, InputTriggerCrumb, InputTriggerPick,
  InputTriggerSource, SubmitAttachment, SubmitEnvelope, SubmitOutcome, TokenSpan, TriggerChar,
  TriggerGuard, TriggerPosition,
} from '../types.ts'
export type { DetectTrigger, ExactMatch, MenuEvent, MenuReduce, MenuState, TriggerHit } from '../core/contract.ts'
export type { InputTriggerServiceContract } from './contract.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The outward face only; the concrete service stays inside this plugin. */
    inputTriggers: import('./contract.ts').InputTriggerServiceContract
  }
}

/** Sessions own the controllers; locale changes refresh open menus. */
export const inject = ['sessions', 'locale']

/**
 * Mount the input trigger service.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  ctx.plugin(InputTriggerService)
}
