import { describe, expect, it } from 'vitest'
import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { classify, decodeCallback, encodeCallback, isAuthRejected, isNotModified } from '@deepseek-ai/cordis-plugin-im-adapter-telegram'
import { MtTimeoutError, tl } from '@mtcute/core'

describe('callback data', () => {
  it('sends a short id and payload as they are', () => {
    expect(encodeCallback('stop:1')).toEqual({ data: 'stop:1' })
    expect(encodeCallback('a', 'b c')).toEqual({ data: 'a\nb c' })
    expect(decodeCallback('stop:1')).toEqual({ kind: 'plain', id: 'stop:1' })
    expect(decodeCallback('a\nb c')).toEqual({ kind: 'plain', id: 'a', data: 'b c' })
  })

  it('takes exactly 64 bytes as they are and hashes 65', () => {
    expect(encodeCallback('x'.repeat(64))).toEqual({ data: 'x'.repeat(64) })
    const long = encodeCallback('x'.repeat(65))
    expect(long.data).toMatch(/^~[\w-]{22}$/)
    expect(long.hashed).toEqual({ id: 'x'.repeat(65) })
    // Multibyte: 22 CJK characters are 66 bytes.
    expect(encodeCallback('中'.repeat(22)).hashed).toEqual({ id: '中'.repeat(22) })
  })

  it('hashes ids that would decode ambiguously, deterministically', () => {
    expect(encodeCallback('~x').hashed).toEqual({ id: '~x' })
    expect(encodeCallback('a\nb').hashed).toEqual({ id: 'a\nb' })
    expect(encodeCallback('a', 'x'.repeat(80)).data).toBe(encodeCallback('a', 'x'.repeat(80)).data)
    expect(encodeCallback('a', 'x'.repeat(80)).data).not.toBe(encodeCallback('a', 'y'.repeat(80)).data)
    expect(encodeCallback('a', '').data).toBe('a\n')
    expect(decodeCallback(encodeCallback('a', 'x'.repeat(80)).data)).toMatchObject({ kind: 'hashed' })
  })
})

describe('classify', () => {
  it('maps flood waits (including parsed FLOOD_PREMIUM_WAIT_%d and generic 420) to rate-limit with the wait', () => {
    const error = classify(new tl.RpcError(420, 'FLOOD_WAIT_7'))
    expect(error).toMatchObject({ kind: 'rate-limit', retryAfterMs: 7000, code: 'FLOOD_WAIT', published: 'no' })
    expect(classify(new tl.RpcError(420, 'SLOWMODE_WAIT_3'))).toMatchObject({ kind: 'rate-limit', retryAfterMs: 3000 })
    const parsedPremium = Object.assign(new tl.RpcError(420, 'FLOOD_PREMIUM_WAIT_%d'), { seconds: 5 })
    expect(classify(parsedPremium)).toMatchObject({ kind: 'rate-limit', retryAfterMs: 5000, code: 'FLOOD_PREMIUM_WAIT', published: 'no' })
    expect(classify(new tl.RpcError(420, 'FLOOD_PREMIUM_WAIT_4'))).toMatchObject({ kind: 'rate-limit', retryAfterMs: 4000, code: 'FLOOD_PREMIUM_WAIT' })
    expect(classify(new tl.RpcError(420, 'SOME_FUTURE_FLOOD'))).toMatchObject({ kind: 'rate-limit', retryAfterMs: 1000, code: 'SOME_FUTURE_FLOOD' })
  })

  it('maps the platform error names onto kinds', () => {
    expect(classify(new tl.RpcError(400, 'MESSAGE_TOO_LONG')).kind).toBe('limit')
    expect(classify(new tl.RpcError(403, 'CHAT_WRITE_FORBIDDEN')).kind).toBe('permission')
    expect(classify(new tl.RpcError(400, 'MESSAGE_ID_INVALID')).kind).toBe('not-found')
    expect(classify(new tl.RpcError(401, 'AUTH_KEY_UNREGISTERED')).kind).toBe('fatal')
    expect(classify(new tl.RpcError(400, 'SOMETHING_ELSE')).kind).toBe('invalid')
    const internal = classify(new tl.RpcError(500, 'INTERNAL'))
    expect(internal).toMatchObject({ kind: 'retryable', published: 'unknown' })
  })

  it('maps timeouts and socket/DNS errors to retryable, everything else to fatal', () => {
    expect(classify(new MtTimeoutError(1000)).kind).toBe('retryable')
    expect(classify(Object.assign(new Error('reset'), { code: 'ECONNRESET' })).kind).toBe('retryable')
    expect(classify(Object.assign(new Error('dns'), { code: 'EAI_AGAIN' })).kind).toBe('retryable')
    expect(classify(new Error('boom')).kind).toBe('fatal')
    const same = new PlatformError('limit', 'x')
    expect(classify(same)).toBe(same)
  })

  it('whitelists explicit RPC auth rejections in isAuthRejected', () => {
    expect(isAuthRejected(new tl.RpcError(401, 'AUTH_KEY_UNREGISTERED'))).toBe(true)
    expect(isAuthRejected(new tl.RpcError(401, 'SESSION_REVOKED'))).toBe(true)
    expect(isAuthRejected(new tl.RpcError(400, 'API_ID_INVALID'))).toBe(false)
    expect(isAuthRejected(Object.assign(new Error('dns'), { code: 'EAI_AGAIN' }))).toBe(false)
    expect(isAuthRejected(new Error('boom'))).toBe(false)
  })

  it('recognizes MESSAGE_NOT_MODIFIED', () => {
    expect(isNotModified(new tl.RpcError(400, 'MESSAGE_NOT_MODIFIED'))).toBe(true)
    expect(isNotModified(new Error('x'))).toBe(false)
  })
})
