/** Browser-safe application casting identities and live state. */
import type { Volatile } from '@deepseek-ai/cordis'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { FrameRxId } from '@deepseek-ai/dsh-frame-forwarding/types'
import type {} from '@deepseek-ai/dsh-typert-protocol'

/** Subscription timing published to the Desktop client. */
export interface AppCastClientConfig {
  /** Delay before reopening an interrupted preview subscription. */
  reconnectDelayMs: Volatile<number>
}

/** Host-owned capture identity, valid until that capture ends. */
export type AppCastId = Branded<'AppCastId'>
/** Display metadata; native handles and producer credentials remain in the Host. */
export interface AppCastWindow {
  /** Application name from the CUA authorization that admitted the operation. */
  readonly appName: string
  /** Window title that the helper reads when capture starts. */
  readonly title: string
  readonly width: number
  readonly height: number
}
/** Where the Client finds a capture's frames. */
export interface AppCastMedia {
  /** Desktop frame-forwarding receive channel carrying the capture. */
  readonly rx: FrameRxId
}

/** Failure categories shown in a preview. */
export type AppCastFailureCode =
  | 'screen-recording-required'
  | 'capture-unavailable'
  | 'capture-failed'

/** Why a capture stopped; the Client localizes the code and keeps the detail for diagnostics. */
export interface AppCastFailure {
  readonly code: AppCastFailureCode
  /** Credential-free native diagnostic. */
  readonly detail?: string
}

/** A virtual pointer action in document coordinates, measured from the top left in macOS points or Windows pixels. */
export interface AppCastPointer {
  /** Distinguishes repeated actions at the same position in this preview. */
  readonly sequence: number
  readonly x: number
  readonly y: number
  readonly reducedMotion: boolean
  readonly gesture:
    | { readonly kind: 'move' }
    | { readonly kind: 'click'; readonly count: number }
    | { readonly kind: 'drag'; readonly toX: number; readonly toY: number; readonly durationMs: number }
}

/** Live capture state; each event replaces the previous state for this capture. */
export interface AppCastState {
  readonly id: AppCastId
  readonly active: boolean
  readonly status: 'starting' | 'streaming' | 'failed'
  readonly window?: AppCastWindow
  readonly media?: AppCastMedia
  /** Most recent pointer action in this turn, absent until a target can be placed in this document. */
  readonly pointer?: AppCastPointer
  readonly failure?: AppCastFailure
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Capture failures classified without transmitting private producer credentials. */
    'appCast/native': {
      /** Capture, Remote and helper-process failures share one wire category; only state failures reach a panel. */
      code: AppCastFailureCode | 'permission-denied' | 'window-not-found' | 'cancelled' | 'busy' | 'invalid-request' | 'native-error'
    }
  }
}
