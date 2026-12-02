/** Which platform pages the IM bots page may show and open. */
import { expect, it } from 'vitest'
import { isOpenablePage } from '../src/links.ts'

it('admits HTTPS pages and HTTP pages on a loopback host only', () => {
  expect(isOpenablePage('https://open.feishu.cn/page/launcher?user_code=A')).toBe(true)
  expect(isOpenablePage('http://127.0.0.1:8080/callback')).toBe(true)
  expect(isOpenablePage('http://localhost/callback')).toBe(true)
  expect(isOpenablePage('http://[::1]/callback')).toBe(true)
  expect(isOpenablePage('http://open.feishu.cn/page')).toBe(false)
  expect(isOpenablePage('javascript:alert(1)')).toBe(false)
  expect(isOpenablePage('not a url')).toBe(false)
})
