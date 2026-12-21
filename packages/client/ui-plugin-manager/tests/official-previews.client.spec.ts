import { afterEach, describe, expect, it, vi } from 'vitest'
import { bundledOfficialPreviews, officialPreviewFile, type OfficialPreviewMap } from '../src/client/official-previews.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('official preview convention lookup', () => {
  it('returns an empty map when the build-time define is absent and reads it when present', () => {
    expect(bundledOfficialPreviews()).toEqual({})
    const map: OfficialPreviewMap = { '@deepseek-ai/dsh-experimental-forge-bundle': { default: true, zh: true } }
    vi.stubGlobal('__DSH_OFFICIAL_PREVIEWS__', map)
    expect(bundledOfficialPreviews()).toEqual(map)
  })

  it('selects preview.zh.svg for Chinese locales and falls back to preview.svg or zh-only', () => {
    const previews: OfficialPreviewMap = {
      '@deepseek-ai/both': { default: true, zh: true },
      '@deepseek-ai/default-only': { default: true },
      '@deepseek-ai/zh-only': { zh: true },
      '@deepseek-ai/empty': {},
    }
    expect(officialPreviewFile('@deepseek-ai/both', 'zh-CN', previews)).toBe('preview.zh.svg')
    expect(officialPreviewFile('@deepseek-ai/both', 'zh', previews)).toBe('preview.zh.svg')
    expect(officialPreviewFile('@deepseek-ai/both', 'en-US', previews)).toBe('preview.svg')
    expect(officialPreviewFile('@deepseek-ai/default-only', 'zh-CN', previews)).toBe('preview.svg')
    expect(officialPreviewFile('@deepseek-ai/zh-only', 'en', previews)).toBe('preview.zh.svg')
    expect(officialPreviewFile('@deepseek-ai/empty', 'en', previews)).toBeUndefined()
    expect(officialPreviewFile('@deepseek-ai/unknown', 'en', previews)).toBeUndefined()
  })
})
