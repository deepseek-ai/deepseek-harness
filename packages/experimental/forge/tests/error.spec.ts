import { HarnessError } from '@deepseek-ai/dsh-error'
import { describe, expect, it } from 'vitest'
import { FORGE_ERROR_CODES, ForgeError } from '../src/errors.ts'

describe('ForgeError', () => {
  it.each(FORGE_ERROR_CODES)('is a HarnessError named ForgeError with code %s', (code) => {
    const cause = new Error('host detail')
    const error = new ForgeError('forge call failed', code, { cause })

    expect(error).toBeInstanceOf(HarnessError)
    expect(error).toMatchObject({ name: 'ForgeError', code, message: 'forge call failed', cause })
  })
})
