/**
 * A texture Main sends to the product renderer settles once: released after the renderer's reference is gone, or
 * invalidated when its document goes first. Main's own import outlives the transfer.
 */
import { beforeEach, expect, it, vi } from 'vitest'
import { DESKTOP_IPC } from '../src/ipc.ts'
import { sendSharedTexture, type SentSharedTextureSettlement } from '../src/shared-texture/transfer.ts'

const frameSend = vi.fn<(channel: string, message: unknown) => void>()
const frame = { send: frameSend } as Partial<Electron.WebFrameMain> as Electron.WebFrameMain
const imported = { startTransferSharedTexture: vi.fn(() => ({ transfer: 'transfer-data' }) as Partial<Electron.SharedTextureTransfer> as Electron.SharedTextureTransfer) }
const settle = vi.fn<(settlement: SentSharedTextureSettlement) => void>()
const send = () => sendSharedTexture(frame, 1, imported, '{"viewId":"view"}', settle)

beforeEach(() => { vi.clearAllMocks() })

it('transfers the import, delivers on the renderer\'s token, and settles released once when the renderer releases', async () => {
  const sent = send()
  expect(imported.startTransferSharedTexture).toHaveBeenCalledOnce()
  expect(frameSend).toHaveBeenCalledExactlyOnceWith(DESKTOP_IPC.sharedTexture,
    { id: 1, transfer: { transfer: 'transfer-data' }, metadata: '{"viewId":"view"}' })
  sent.imported({ syncToken: 'created' })
  sent.imported({ error: 'ignored' })
  await expect(sent.delivered).resolves.toBeUndefined()
  expect(settle).not.toHaveBeenCalled()
  sent.released()
  expect(settle).toHaveBeenCalledExactlyOnceWith('released')
  sent.released()
  sent.abandon()
  expect(settle).toHaveBeenCalledOnce()
})

it('counts a release ahead of the import report as the import, delivering and settling released', async () => {
  const sent = send()
  sent.released()
  await expect(sent.delivered).resolves.toBeUndefined()
  expect(settle).toHaveBeenCalledExactlyOnceWith('released')
  sent.imported({ error: 'late' })
  await expect(sent.delivered).resolves.toBeUndefined()
})

it('settles released at once when the renderer refuses the texture without importing it', async () => {
  const sent = send()
  sent.imported({ error: 'Shared textures have no consumer' })
  await expect(sent.delivered).rejects.toThrow('The product renderer could not import the shared texture: Shared textures have no consumer')
  expect(settle).toHaveBeenCalledExactlyOnceWith('released')
  // The texture is reusable; a later report or document loss changes nothing.
  sent.released()
  sent.abandon()
  expect(settle).toHaveBeenCalledOnce()
})

it('invalidates a frame whose renderer import lost GPU synchronization', async () => {
  const sent = send()
  sent.imported({ error: 'GPU sync lost', invalidated: true })
  await expect(sent.delivered).rejects.toThrow('GPU sync lost')
  expect(settle).toHaveBeenCalledExactlyOnceWith('invalidated')
  sent.released()
  expect(settle).toHaveBeenCalledOnce()
})

it('settles invalidated at once when the document goes before the renderer imports', async () => {
  const sent = send()
  const rejection = expect(sent.delivered).rejects.toThrow('The product document closed before importing the shared texture')
  sent.abandon()
  expect(settle).toHaveBeenCalledExactlyOnceWith('invalidated')
  await rejection
  // The renderer's later reports and a second abandon change nothing.
  sent.imported({ syncToken: 'late' })
  sent.released()
  sent.abandon()
  expect(settle).toHaveBeenCalledOnce()
})

it('settles invalidated when the document goes while the renderer still holds the texture', async () => {
  const sent = send()
  sent.imported({ syncToken: 'created' })
  await sent.delivered
  sent.abandon()
  expect(settle).toHaveBeenCalledExactlyOnceWith('invalidated')
  sent.released()
  expect(settle).toHaveBeenCalledOnce()
  await expect(sent.delivered).resolves.toBeUndefined()
})

it.each([
  ['the transfer', () => { imported.startTransferSharedTexture.mockImplementationOnce(() => { throw new Error('The shared texture has been released.') }) }, 'The shared texture has been released.'],
  ['the send', () => { frameSend.mockImplementationOnce(() => { throw new Error('Render frame was disposed') }) }, 'Render frame was disposed'],
] as const)('settles released before returning when %s fails, with its delivery rejected', async (_case, arrange, message) => {
  arrange()
  const sent = send()
  expect(settle).toHaveBeenCalledExactlyOnceWith('released')
  await expect(sent.delivered).rejects.toThrow(message)
  sent.imported({ syncToken: 'late' })
  sent.abandon()
  expect(settle).toHaveBeenCalledOnce()
})
