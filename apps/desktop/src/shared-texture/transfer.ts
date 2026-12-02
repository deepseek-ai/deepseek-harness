/**
 * One transfer of a Main-held texture import to the product renderer, tracked until the renderer's reference is gone
 * or unobservable. Desktop carries the texture over its own IPC with Electron's `sharedTexture.subtle` operations
 * rather than `sendSharedTexture`, whose 1000 ms acknowledgement deadline lets Main drop a texture a busy renderer
 * still imports ([`sharedTexture`](https://www.electronjs.org/docs/latest/api/shared-texture)). Main's own reference
 * belongs to its import cache and outlives the transfer.
 */
import type { WebFrameMain } from 'electron'
import { DESKTOP_IPC } from '../ipc.ts'

/** Main → product renderer message on `DESKTOP_IPC.sharedTexture`. */
export interface SharedTextureTransferMessage {
  /** Presentation identifier the renderer echoes in its import result and release. */
  readonly id: number
  readonly transfer: Electron.SharedTextureTransfer
  /** The Host's metadata as the UTF-8 JSON text it sent, or `''` for none; the product preload parses it. */
  readonly metadata: string
}

/** The renderer's import result on `DESKTOP_IPC.sharedTextureImported`: its reference's creation sync token, or why it has none. */
export type SharedTextureRendererImport = Electron.SharedTextureSyncToken | { readonly error: string; readonly invalidated?: true }

/** How one sent texture ended: the renderer's reference observed released, or its document gone first. */
export type SentSharedTextureSettlement = 'released' | 'invalidated'

/** One texture Main sent to the product renderer. */
export interface SentSharedTexture {
  /** Resolves once the renderer holds its own reference; rejects when its import failed or {@link abandon} ran first. */
  readonly delivered: Promise<void>
  /**
   * Apply the renderer's import result. Only the first result counts.
   * @param result - The renderer's report.
   */
  imported(result: SharedTextureRendererImport): void
  /** The renderer released its reference after the GPU work that used it completed. */
  released(): void
  /** The document is gone: settle as `invalidated` at once unless already settled, and ignore the renderer's later messages. */
  abandon(): void
}

/**
 * Transfer one import and send it to a renderer frame. The caller validates the recipient and keeps the import for
 * the whole transfer; renderer messages arrive through the returned object.
 * @param frame - Authorized renderer frame.
 * @param id - Presentation identifier the renderer echoes.
 * @param imported - Main's import of the texture.
 * @param metadata - Host metadata text forwarded unparsed to the renderer.
 * @param settle - Called exactly once: `released` once the renderer's reference is gone and the GPU work that used it
 *   has completed, where a failed send and a failed renderer import count the reference as gone; `invalidated` when
 *   GPU synchronization fails or {@link SentSharedTexture.abandon} runs first. A failed send settles before this
 *   returns.
 * @returns The sent texture, whose `delivered` rejects when Electron cannot transfer or send it.
 */
export function sendSharedTexture(
  frame: WebFrameMain,
  id: number,
  imported: Pick<Electron.SharedTextureImportedSubtle, 'startTransferSharedTexture'>,
  metadata: string,
  settle: (settlement: SentSharedTextureSettlement) => void,
): SentSharedTexture {
  const delivery = Promise.withResolvers<void>()
  let answered = false
  let settled = false
  const finish = (settlement: SentSharedTextureSettlement): void => {
    if (settled) return
    settled = true
    settle(settlement)
  }
  const sent: SentSharedTexture = {
    delivered: delivery.promise,
    imported(result) {
      if (answered) return
      answered = true
      if ('syncToken' in result) {
        delivery.resolve()
        return
      }
      delivery.reject(new Error(result.invalidated ? result.error : `The product renderer could not import the shared texture: ${result.error}`))
      finish(result.invalidated ? 'invalidated' : 'released')
    },
    released() {
      // The renderer releases only a reference it holds, so a release ahead of its import report implies the import.
      if (!answered) {
        answered = true
        delivery.resolve()
      }
      finish('released')
    },
    abandon() {
      // The renderer's reference died with its document or process, or survives unobserved; either way it will not be
      // reported, so the texture is never counted as released.
      finish('invalidated')
      if (answered) return
      answered = true
      delivery.reject(new Error('The product document closed before importing the shared texture'))
    },
  }
  try {
    const message: SharedTextureTransferMessage = { id, transfer: imported.startTransferSharedTexture(), metadata }
    frame.send(DESKTOP_IPC.sharedTexture, message)
  } catch (error) {
    answered = true
    delivery.reject(error)
    finish('released')
  }
  return sent
}
