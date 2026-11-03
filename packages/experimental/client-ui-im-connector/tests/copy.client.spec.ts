/** Localized names of platforms and run states, and the summaries of Remote failures. */
import { expect, it } from 'vitest'
import { makeTranslate, RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { failureText, platformName, provisionReason, stateText } from '../src/client/copy.ts'
import { en } from '../src/client/locales.ts'

const t = makeTranslate(en)

it('names known platforms and keeps an unknown id', () => {
  expect([platformName('lark', t), platformName('qq', t), platformName('slack', t)]).toEqual(['Feishu / Lark', 'QQ', 'slack'])
})

it('labels every run state with its dot', () => {
  expect([
    stateText({ kind: 'stopped' }, t), stateText({ kind: 'unavailable' }, t), stateText({ kind: 'conflict' }, t),
    stateText({ kind: 'starting' }, t), stateText({ kind: 'failed', error: 'bad secret' }, t),
    stateText({ kind: 'running', status: 'online' }, t), stateText({ kind: 'running', status: 'offline' }, t),
    stateText({ kind: 'running', status: 'reconnect' }, t),
  ]).toEqual([
    { label: en.stateStopped, dot: 'idle' }, { label: en.stateUnavailable, dot: 'warning' },
    { label: en.stateConflict, dot: 'error' }, { label: en.stateStarting, dot: 'ongoing' },
    { label: 'Failed: bad secret', dot: 'error' }, { label: en.stateOnline, dot: 'done' },
    { label: en.stateOffline, dot: 'warning' }, { label: en.stateConnecting, dot: 'ongoing' },
  ])
})

it('reads a provisioning reason only from a provisioning failure with string details', () => {
  expect(provisionReason(new RemoteError('imConnector/provision-failed', 'x', { reason: 'expired' }))).toBe('expired')
  expect(provisionReason(new RemoteError('imConnector/provision-failed', 'x', {}))).toBeUndefined()
  expect(provisionReason(Object.assign(new Error('x'), { code: 'imConnector/provision-failed' }))).toBeUndefined()
  expect(provisionReason(Object.assign(new Error('x'), { code: 'imConnector/provision-failed', details: null }))).toBeUndefined()
  expect(provisionReason(new RemoteError('imConnector/conflict', 'x', {}))).toBeUndefined()
  expect(failureText(new RemoteError('imConnector/not-found', 'gone', {}), t)).toEqual({ summary: en.errorNotFound, detail: 'gone' })
})
