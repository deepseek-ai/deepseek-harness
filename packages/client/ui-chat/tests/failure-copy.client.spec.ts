/** Which localized copy each stable failure code receives. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { LLM_FAILURE_CODES } from '@deepseek-ai/dsh-llm/src/error.ts'
import { describe, expect, it } from 'vitest'
import { FAILURE_RULES, failureCopy } from '../src/client/chat/failure-copy.ts'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locale.ts'

const inChinese = makeTranslate(zh)

/** Codes raised only while registering adapters, listing models, or signing in. */
const OUTSIDE_TURNS = [
  'DISCOVERY_FAILED', 'DISCOVERY_UNSUPPORTED', 'DUPLICATE_ADAPTER', 'DUPLICATE_DIRECTORY', 'DUPLICATE_DISCOVERY',
  'INVALID_ADAPTER', 'INVALID_CATALOG', 'INVALID_DIRECTORY', 'INVALID_DISCOVERY', 'NO_CREDENTIAL_STORE', 'NO_DISCOVERY',
  'REGISTRATION_DISPOSED', 'UNSTORABLE_PROVIDER_ID',
]

/**
 * Failure codes the Host lets a user continue. A Client test cannot import the Host module that owns
 * the list, so the codes are read from its source text.
 */
function continuableCodes(): string[] {
  const source = readFileSync(fileURLToPath(new URL('../../../api/session-controller/src/continuation.ts', import.meta.url)), 'utf8')
  const list = /CONTINUABLE_FAILURES[^[]*\[([^\]]*)\]/u.exec(source)?.[1] ?? ''
  return Array.from(list.matchAll(/'([A-Z_]+)'/gu), match => match[1] ?? '')
}

describe('failure copy', () => {
  it('classifies every built-in failure code as reaching a Turn or not', () => {
    const classified = [...FAILURE_RULES.keys(), ...OUTSIDE_TURNS]
    expect(Object.keys(LLM_FAILURE_CODES).filter(code => !classified.includes(code))).toEqual([])
    expect(OUTSIDE_TURNS.filter(code => FAILURE_RULES.has(code))).toEqual([])
  })

  it('names the Continue button exactly for the codes the Host can continue', () => {
    const continuable = continuableCodes()
    expect(continuable).not.toEqual([])
    const naming = [...FAILURE_RULES.keys()].filter(code => failureCopy(code, '', inChinese).message.includes('\u25B6'))
    expect(naming.toSorted()).toEqual(continuable.toSorted())
  })

  it('states the cause and the next step', () => {
    expect(failureCopy('MISSING_CREDENTIAL', 'llm-deepseek: no API key', inChinese)).toEqual({
      cause: '尚未配置 API 密钥',
      message: '尚未配置 API 密钥，请在「设置 → 模型」中添加，或改选其他可用模型',
    })
    expect(failureCopy('RATE_LIMIT', '429 slow down', makeTranslate(en))).toEqual({
      cause: 'Too many requests',
      message: 'Too many requests. Wait a moment, then select \u25B6\uFE0E to continue.',
      diagnostic: '429 slow down',
    })
  })

  it('points a signed-in user at the address, because the account sign-in is sent to one origin only', () => {
    expect(failureCopy('ACCOUNT_SIGN_IN_REQUIRED', 'Sign in to DeepSeek', inChinese)).toEqual({
      cause: '需要登录 DeepSeek 账号',
      message: '需要登录 DeepSeek 账号，请登录后重新发送；如已登录，请检查 API 地址',
    })
  })

  it('keeps the HTTP status of an unclassified provider answer', () => {
    expect(failureCopy('HTTP_404', 'not here', inChinese)).toEqual({
      cause: '模型服务拒绝了请求（HTTP 404）',
      message: '模型服务拒绝了请求（HTTP 404），请检查 API 地址和模型',
      diagnostic: 'not here',
    })
  })

  it.each([undefined, 'PLUGIN_EXPLODED', 'constructor'])('reads code %s as an internal error with its diagnostic', (code) => {
    expect(failureCopy(code, 'plugin exploded', inChinese)).toEqual({
      cause: 'DeepSeek Harness 内部出错',
      message: 'DeepSeek Harness 内部出错，请重新发送；多次出现时，请反馈并附上详情',
      diagnostic: 'plugin exploded',
    })
  })

  it.each(['AUTH', 'ACCOUNT_TOKEN_INVALID'])('never offers the text of a rejected credential for %s', (code) => {
    expect(failureCopy(code, 'bad key sk-secret', inChinese)).not.toHaveProperty('diagnostic')
  })

  it('omits an empty diagnostic', () => {
    expect(failureCopy('SERVER', '', inChinese)).not.toHaveProperty('diagnostic')
  })

  it.each(Object.entries({ zh, en, ja, es, fr, de, ru, pt }))('keeps the status and Continue glyph in %s', (_locale, dictionary) => {
    const t = makeTranslate(dictionary)
    expect(failureCopy('HTTP_404', '', t).cause).toContain('HTTP 404')
    for (const code of ['TRANSPORT', 'TIMEOUT', 'RATE_LIMIT', 'EMPTY_RESPONSE']) {
      expect(failureCopy(code, '', t).message).toContain('\u25B6\uFE0E')
    }
  })
})
