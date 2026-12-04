/**
 * Tests for the shared escalation vocabulary and choreography: the strictly-
 * wider ladder, the argument-pairing validation, the model-facing markers, and
 * {@link approveEscalation}'s ordered fail-closed sequence. Both enforcing tool
 * families (`dsh-tool-bash`, `dsh-tool-fs`) delegate here, so the ordering and
 * verbatim texts are pinned once, next to the vocabulary that owns them.
 */

import { describe, expect, it } from 'vitest'
import {
  ESCALATION_TARGETS,
  SandboxEscalationError,
  WIDER_MODES,
  approveEscalation,
  escalationHintMarker,
  sandboxDenialMarker,
  sandboxPermissionsDescription,
  validateEscalationArgs,
} from '@deepseek-ai/dsh-sandbox'
import type { EscalationApprover, EscalationOutcome, SandboxEscalationErrorCode } from '@deepseek-ai/dsh-sandbox'
import { escalationDisplayReason } from '../src/locales.ts'

/** Every locale the approval prompt ships a translation for. */
const LOCALES = ['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh']

/** The structured identity a failed escalation records on `tool/result`. */
const escalationError = (code: SandboxEscalationErrorCode): unknown => expect.objectContaining({ name: 'SandboxEscalationError', code })

/** The synchronous failure `run` throws. */
function thrown(run: () => void): unknown {
  try {
    run()
  } catch (error: unknown) {
    return error
  }
  throw new Error('expected a throw')
}

describe('the strictly-wider ladder', () => {
  it('read-only escalates to either wider mode; workspace-write only to full access', () => {
    expect(WIDER_MODES['read-only']).toEqual(['workspace-write', 'danger-full-access'])
    expect(WIDER_MODES['workspace-write']).toEqual(['danger-full-access'])
    expect(WIDER_MODES['danger-full-access']).toBeUndefined()
  })

  it('the target enum is the closed set every session could escalate TO (read-only is the floor)', () => {
    expect(ESCALATION_TARGETS).toEqual(['workspace-write', 'danger-full-access'])
  })
})

describe('validateEscalationArgs', () => {
  it('accepts neither field, or both with a non-empty justification', () => {
    expect(() => { validateEscalationArgs(undefined, undefined) }).not.toThrow()
    expect(() => { validateEscalationArgs('workspace-write', 'because the workspace needs it') }).not.toThrow()
  })

  it('rejects one field without the other, and a blank justification', () => {
    expect(() => { validateEscalationArgs('workspace-write', undefined) }).toThrow(/requires a justification/)
    expect(() => { validateEscalationArgs(undefined, 'orphan reason') }).toThrow(/only valid together with sandbox_permissions/)
    expect(() => { validateEscalationArgs('workspace-write', '   ') }).toThrow(/non-empty sentence/)
    for (const [mode, justification] of [['workspace-write', undefined], [undefined, 'orphan reason'], ['workspace-write', '   ']] as const) {
      const error = thrown(() => { validateEscalationArgs(mode, justification) })
      expect(error).toBeInstanceOf(SandboxEscalationError)
      expect(error).toEqual(escalationError('SANDBOX_ESCALATION_INVALID_ARGUMENT'))
    }
  })
})

describe('the model-facing markers', () => {
  it('the denial marker names the mode', () => {
    expect(sandboxDenialMarker('read-only')).toBe('[sandbox: file access denied under read-only mode]')
    expect(sandboxDenialMarker('workspace-write')).toBe('[sandbox: file access denied under workspace-write mode]')
  })

  it('the sandbox_permissions description names the family subject', () => {
    expect(sandboxPermissionsDescription('command')).toBe('The narrowest wider sandbox mode for a one-shot retry of the exact command the sandbox just denied; the retry asks the user for approval.')
    expect(sandboxPermissionsDescription('operation')).toBe('The narrowest wider sandbox mode for a one-shot retry of the exact operation the sandbox just denied; the retry asks the user for approval.')
  })

  it('the hint marker names the family subject', () => {
    expect(escalationHintMarker('command')).toContain('retry this exact command once with sandbox_permissions')
    expect(escalationHintMarker('operation')).toContain('retry this exact operation once with sandbox_permissions')
  })
})

describe('approveEscalation', () => {
  const req = (over: Partial<Parameters<typeof approveEscalation>[0]> = {}) => ({
    requestedMode: 'workspace-write',
    justification: 'the user asked to write in the workspace',
    effectiveMode: 'read-only' as const,
    subject: 'command',
    ...over,
  })
  /** An approver that records the request and returns a fixed outcome. */
  const approver = (outcome: EscalationOutcome, sink?: (req: unknown) => void): EscalationApprover => ({
    request: async (request) => { sink?.(request); return outcome },
  })
  const ingredients = (over: Partial<Parameters<typeof approveEscalation>[1]> = {}) => ({
    approver: approver('allowed-once'),
    agent: {},
    callId: 'call-1',
    toolName: 'bash',
    ...over,
  })

  it('grants: returns the requested mode, asking through the approver with the audit reason', async () => {
    const seen: { reason?: string }[] = []
    const granted = await approveEscalation(req(), ingredients({ approver: approver('allowed-once', r => seen.push(r as { reason?: string })) }))
    expect(granted).toBe('workspace-write')
    expect(seen[0]?.reason).toBe('escalate sandbox to workspace-write: the user asked to write in the workspace')
    expect(seen[0]).toMatchObject({
      displayReason: {
        en: 'Allow this operation with workspace-write permissions: the user asked to write in the workspace',
        zh: '允许本次操作使用 workspace-write 权限：the user asked to write in the workspace',
        ja: 'workspace-write 権限でこの操作を許可します：the user asked to write in the workspace',
      },
    })
  })

  it('names the execution environment and its directory in the audit reason and the prompt', async () => {
    const seen: unknown[] = []
    const environment = { name: 'Build host', directory: '/srv/build' }
    const granted = await approveEscalation(
      req({ requestedMode: 'danger-full-access', environment }),
      ingredients({ approver: approver('allowed-once', r => seen.push(r)) }),
    )
    expect(granted).toBe('danger-full-access')
    expect(seen).toEqual([expect.objectContaining({
      reason: 'escalate sandbox to danger-full-access on Build host in /srv/build: the user asked to write in the workspace',
      displayReason: escalationDisplayReason('danger-full-access', 'the user asked to write in the workspace', environment),
    })])
    expect(seen[0]).toMatchObject({
      displayReason: {
        en: 'Allow this operation on Build host in /srv/build with danger-full-access permissions: the user asked to write in the workspace',
      },
    })
  })

  it.each(ESCALATION_TARGETS)('repeating %s succeeds without asking for approval', async (mode) => {
    const seen: unknown[] = []
    const request = req({ requestedMode: mode, effectiveMode: mode })
    await expect(approveEscalation(request, ingredients({ approver: approver('rejected', r => seen.push(r)) })))
      .resolves.toBe(mode)
    expect(seen).toEqual([])
    await expect(approveEscalation(request, ingredients({ approver: undefined, agent: undefined })))
      .resolves.toBe(mode)
  })

  it.each([
    ['read-only', 'workspace-write'],
    ['read-only', 'danger-full-access'],
    ['workspace-write', 'danger-full-access'],
  ] as const)('a weaker %s target keeps the effective %s mode without asking', async (requestedMode, effectiveMode) => {
    const seen: unknown[] = []
    const request = req({ requestedMode, effectiveMode })
    await expect(approveEscalation(request, ingredients({ approver: approver('rejected', r => seen.push(r)) })))
      .resolves.toBe(effectiveMode)
    await expect(approveEscalation(request, ingredients({ approver: undefined, agent: undefined })))
      .resolves.toBe(effectiveMode)
    expect(seen).toEqual([])
  })

  it('an unknown target or effective mode fails closed without asking', async () => {
    const seen: unknown[] = []
    const spy = ingredients({ approver: approver('allowed-once', r => seen.push(r)) })
    await expect(approveEscalation(req({ requestedMode: 'unknown-mode' }), spy))
      .rejects.toThrow('unsupported sandbox escalation from "read-only" to "unknown-mode"')
    await expect(approveEscalation(req({ requestedMode: 'unknown-mode' }), spy))
      .rejects.toEqual(escalationError('SANDBOX_ESCALATION_INVALID_ARGUMENT'))
    await expect(approveEscalation(req({ requestedMode: 'read-only', effectiveMode: 'unknown-mode' as never }), spy))
      .rejects.toThrow('unsupported sandbox escalation from "unknown-mode" to "read-only"')
    expect(seen).toEqual([])
  })

  it('a missing approval service and an agent-less call each fail closed with distinct text', async () => {
    await expect(approveEscalation(req(), ingredients({ approver: undefined }))).rejects.toThrow(/no approval service is composed/)
    await expect(approveEscalation(req(), ingredients({ agent: undefined }))).rejects.toThrow(/no agent to route it through/)
    await expect(approveEscalation(req(), ingredients({ approver: undefined }))).rejects.toEqual(escalationError('SANDBOX_ESCALATION_UNAVAILABLE'))
    await expect(approveEscalation(req(), ingredients({ agent: undefined }))).rejects.toEqual(escalationError('SANDBOX_ESCALATION_UNAVAILABLE'))
  })

  it('maps each non-grant outcome to its distinct verbatim text (subject in the rejection)', async () => {
    await expect(approveEscalation(req({ subject: 'operation' }), ingredients({ approver: approver('rejected') })))
      .rejects.toThrow('the user rejected escalating this operation to "workspace-write"; it stays denied, so stop and explain instead of working around it')
    await expect(approveEscalation(req(), ingredients({ approver: approver('cancelled') })))
      .rejects.toThrow('approval for escalating to "workspace-write" was cancelled')
    await expect(approveEscalation(req(), ingredients({ approver: approver('unavailable') })))
      .rejects.toThrow('no approval channel is available')
  })

  it('codes each non-grant outcome', async () => {
    await expect(approveEscalation(req(), ingredients({ approver: approver('rejected') })))
      .rejects.toEqual(escalationError('SANDBOX_ESCALATION_REJECTED'))
    await expect(approveEscalation(req(), ingredients({ approver: approver('cancelled') })))
      .rejects.toEqual(escalationError('SANDBOX_ESCALATION_CANCELLED'))
    await expect(approveEscalation(req(), ingredients({ approver: approver('unavailable') })))
      .rejects.toEqual(escalationError('SANDBOX_ESCALATION_UNAVAILABLE'))
  })

  it('a cancelled approval for an aborted call rethrows the call\'s cancellation', async () => {
    const controller = new AbortController()
    const reason = new DOMException('caller stopped', 'AbortError')
    controller.abort(reason)
    await expect(approveEscalation(req(), ingredients({ approver: approver('cancelled'), signal: controller.signal })))
      .rejects.toBe(reason)
  })

  it('an outcome outside the closed union trips the exhaustiveness guard (defensive)', async () => {
    await expect(approveEscalation(req(), ingredients({ approver: approver('bogus' as never) }))).rejects.toThrow()
  })
})

describe('escalationDisplayReason', () => {
  // Characters a template or a translation could mangle, which every locale must keep as the model and the provider wrote them.
  const justification = 'rebuild `$TARGET` under ~/.cache — 缓存 & "quotes"'
  const environment = { name: 'GPU box (eu-1)', directory: '/srv/工作 dir' }

  it('translates the prompt of a call on this host into every locale, keeping the justification verbatim', () => {
    const texts = escalationDisplayReason('workspace-write', justification)
    expect(Object.keys(texts).sort()).toEqual(LOCALES)
    for (const [locale, text] of Object.entries(texts)) {
      expect(text, locale).toContain('workspace-write')
      expect(text.endsWith(justification), locale).toBe(true)
    }
    expect(texts.en).toBe(`Allow this operation with workspace-write permissions: ${justification}`)
  })

  it('names the environment and its directory in every locale, keeping them and the justification verbatim', () => {
    const texts = escalationDisplayReason('danger-full-access', justification, environment)
    const local = escalationDisplayReason('danger-full-access', justification)
    expect(Object.keys(texts).sort()).toEqual(LOCALES)
    for (const [locale, text] of Object.entries(texts)) {
      for (const part of ['danger-full-access', environment.name, environment.directory]) expect(text, locale).toContain(part)
      expect(text.endsWith(justification), locale).toBe(true)
      expect(text, locale).not.toBe(local[locale as keyof typeof local])
    }
    expect(texts.en).toBe(`Allow this operation on GPU box (eu-1) in /srv/工作 dir with danger-full-access permissions: ${justification}`)
    expect(texts.zh).toBe(`允许本次操作在 GPU box (eu-1) 的 /srv/工作 dir 中使用 danger-full-access 权限：${justification}`)
  })
})
