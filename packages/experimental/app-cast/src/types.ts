/** Browser-safe application casting identities and live state. */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { FrameRxId } from '@deepseek-ai/dsh-frame-forwarding/types'
import type {} from '@deepseek-ai/dsh-typert-protocol'

/** Host-owned capture identity, valid until that capture ends. */
export type AppCastId = Branded<'AppCastId'>
/** Display metadata; native handles and producer credentials remain in the Host. */
export interface AppCastWindow {
  readonly appName: string
  readonly title: string
  readonly width: number
  readonly height: number
}
/** Where the Client finds a capture's frames. */
export interface AppCastMedia {
  /** Desktop frame-forwarding receive channel carrying the capture. */
  readonly rx: FrameRxId
}

/** Live capture state; each event replaces the previous state for this capture. */
export interface AppCastState {
  readonly id: AppCastId
  readonly visit: number
  readonly active: boolean
  readonly status: 'starting' | 'streaming' | 'failed'
  readonly window?: AppCastWindow
  readonly media?: AppCastMedia
  readonly reason?: string
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Capture failures classified without transmitting private producer credentials. */
    'appCast/native': { code: 'permission-denied' | 'window-not-found' | 'cancelled' | 'busy' | 'invalid-request' | 'native-error' }
  }
}
