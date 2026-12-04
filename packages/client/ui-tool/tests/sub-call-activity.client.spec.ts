/** Activity shared by a program call's sub-calls. */
import { describe, expect, it } from 'vitest'
import type { ToolCallBlock } from '@deepseek-ai/dsh-client-ui-chat/client'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { sharedSubCallActivity } from '../src/client/tool/models/sub-call-activity.ts'

const started = (name: string): ToolCallBlock => ({
  phase: 'start', args: PartialArguments.EMPTY, callId: `call:${name}`, name, argsRaw: '{}', turn: 1, step: 1, time: 1_000, subCalls: [],
})

const settled = (name: string): ToolCallBlock => ({
  kind: 'tool-result', seq: 2, time: 2_000, callId: `call:${name}`, name, args: PartialArguments.EMPTY,
  call: { name, argsRaw: '{}' }, callTime: 1_000, content: [], isError: false, subCalls: [],
})

describe('sharedSubCallActivity', () => {
  it('names the activity of related tools in any stage', () => {
    expect(sharedSubCallActivity([settled('read')])).toBe('read')
    expect(sharedSubCallActivity([settled('read'), started('read_image')])).toBe('read')
    expect(sharedSubCallActivity([settled('web_search'), settled('web_fetch')])).toBe('web')
    expect(sharedSubCallActivity([started('cua'), started('cua')])).toBe('computer')
    expect(sharedSubCallActivity([settled('subagent'), started('subagent_claude_code')])).toBe('agents')
  })

  it('groups code runs with commands, documents with edits, and automation with background jobs', () => {
    expect(sharedSubCallActivity([settled('run_code'), settled('bash')])).toBe('commands')
    expect(sharedSubCallActivity([settled('cua_run_code'), started('terminal_open')])).toBe('commands')
    expect(sharedSubCallActivity([settled('document_render'), settled('apply_patch')])).toBe('edit')
    expect(sharedSubCallActivity([settled('office_render'), settled('office_convert'), settled('office_recalculate')])).toBe('edit')
    expect(sharedSubCallActivity([settled('schedule_create'), settled('job_list')])).toBe('tasks')
  })

  it('names no activity for different activities, an unlisted tool, or no sub-calls', () => {
    expect(sharedSubCallActivity([settled('read'), settled('bash')])).toBeUndefined()
    expect(sharedSubCallActivity([settled('read'), settled('mcp__notes__lookup')])).toBeUndefined()
    expect(sharedSubCallActivity([settled('toString')])).toBeUndefined()
    expect(sharedSubCallActivity([])).toBeUndefined()
  })

  it('leaves the MCP, worktree, and workspace-dependency tools without an activity', () => {
    expect(sharedSubCallActivity([settled('read_mcp_resource')])).toBeUndefined()
    expect(sharedSubCallActivity([settled('enter_worktree')])).toBeUndefined()
    expect(sharedSubCallActivity([settled('load_workspace_dependencies')])).toBeUndefined()
  })
})
