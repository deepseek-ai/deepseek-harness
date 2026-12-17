// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDisclosure } from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/use-disclosure.ts'
import { cleanup, render } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { StartedToolCall, ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { GenericToolCard, type GenericToolCardProps } from '../src/client/tool/toolviews/GenericToolCard.tsx'
import { ToolRow } from '../src/client/tool/components/ToolRow.tsx'
import { BashRow } from '../src/client/tool/toolviews/bash-sample.tsx'
import { zh } from '@deepseek-ai/dsh-client-ui-conversation/src/client/locales.ts'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'

type BashRowProps = Parameters<typeof BashRow>[0]

const t: GenericToolCardProps['t'] = makeTranslate(zh, commonZh)

afterEach(cleanup)

const SID = 'root-1' as SessionId

function listStore() {
  return createSnapshotStore<SessionListState>({
    ids: [SID],
    byId: {
      [SID]: { id: SID, title: 'r', displayTitle: 'r', running: false, retainedBy: {}, blank: false, updatedAt: 0 },
    },
    phase: 'ready',
    workingDirectoryBySession: {},
    projectionsBySession: {},
  })
}

function bashProps(block: StartedToolCall | ToolResultNode): BashRowProps {
  return {
    useDisclosure, callId: 'c1', toolName: 'bash', ...('kind' in block ? { phase: 'result' as const, block: block } : { phase: block.phase, block: block }), openFile: vi.fn(),
    sessionId: SID, useSessions: bindSnapshotSelector(listStore()),
    t,
  } as BashRowProps
}

describe('Tool presentation tails', () => {
  it('ToolRow stopped state retains the business icon and shows a warning summary', () => {
    const view = render(
      <ToolRow useDisclosure={useDisclosure} t={t} variant="bash" icon={<i data-testid="icon" />}
        title="Bash" summary="s" state="stopped" />,
    )
    expect(view.queryByTestId('icon')).not.toBeNull()
    const summary = view.getByText('s')
    expect(summary.parentElement?.className).toContain('stoppedSummary')
  })

  it('a settled others-variant row renders the sparkle icon in the leading slot', () => {
    const settled: ToolResultNode = {
      kind: 'tool-result', seq: 2, time: 2_000, callId: 'c5',
      name: 'todo_write', args: PartialArguments.fromText('{"note":"x"}'),
      call: { name: 'todo_write', argsRaw: '{"note":"x"}' },
      callTime: 1_000,
      content: [], isError: false, subCalls: [],
    }
    const props: GenericToolCardProps = {
      getFileTriggerProps: () => ({}),
      loadImage: vi.fn(() => Promise.reject(new Error('not used'))),
      useDisclosure, callId: 'c5', toolName: 'todo_write', phase: 'result' as const, block: settled, openFile: vi.fn(), t,
    }
    const view = render(<GenericToolCard {...props}
      getFileTriggerProps={() => ({})} />)
    expect(view.container.querySelector('[data-variant="others"] svg')).not.toBeNull()
    expect(view.container.querySelector('[data-state="ok"]')).not.toBeNull()
  })

  it('BashRow summarizes the description without a row click target', () => {
    const settled: ToolResultNode = {
      kind: 'tool-result', seq: 3, time: 3_000, callId: 'c1',
      name: 'bash', args: PartialArguments.fromText('{"command":"make build","description":"Build"}'),
      call: { name: 'bash', argsRaw: '{"command":"make build","description":"Build"}' },
      callTime: 2_000,
      content: [], isError: false, subCalls: [],
    }
    const view = render(<BashRow {...bashProps(settled)} />)
    const row = view.container.querySelector('[data-sample="bash"] [data-disclosure-row]')!
    expect(row.textContent).toContain('运行命令')
    expect(row.textContent).toContain('Build')
    expect(row.getAttribute('data-clickable')).toBeNull()
  })

  it('BashRow retains its business icon for failed and stopped states', () => {
    const running: StartedToolCall = {
      phase: 'start' as const, args: PartialArguments.fromText('{"command":"ls","description":"List"}'), callId: 'c1', name: 'bash', argsRaw: '{"command":"ls","description":"List"}',
      turn: 1, step: 1, time: 1_000, subCalls: [],
    }
    const errorResult: ToolResultNode = {
      kind: 'tool-result', seq: 1, time: 1_000, callId: 'c1',
      name: 'bash', args: PartialArguments.fromText('{"command":"boom"}'),
      call: { name: 'bash', argsRaw: '{"command":"boom"}' },
      callTime: 500,
      content: [], isError: true, subCalls: [],
    }
    const stoppedResult: ToolResultNode = {
      ...errorResult,
      error: { name: 'E', code: 'interrupted' },
    }

    const runningView = render(<BashRow {...bashProps(running)} />)
    expect(runningView.container.querySelector('[data-state="running"]')).not.toBeNull()
    expect(runningView.getByText('运行命令')).toBeTruthy()
    expect(runningView.getByText('List')).toBeTruthy()
    runningView.unmount()

    const errorView = render(<BashRow {...bashProps(errorResult)} />)
    expect(errorView.container.querySelector('[data-sample="bash"]')).not.toBeNull()
    expect(errorView.container.querySelector('[data-state="error"]')).not.toBeNull()
    expect(errorView.container.querySelector('[data-state="error"] svg')).not.toBeNull()
    expect(errorView.getByText('运行命令')).toBeTruthy()
    expect(errorView.container.querySelector('[class*="_errorSummary_"]')).not.toBeNull()
    errorView.unmount()

    const stoppedView = render(<BashRow {...bashProps(stoppedResult)} />)
    expect(stoppedView.container.querySelector('[data-state="stopped"]')).not.toBeNull()
    expect(stoppedView.container.querySelector('[data-state="stopped"] svg')).not.toBeNull()
    const stoppedSummary = stoppedView.getByRole('button').querySelector('[class*="_stoppedSummary_"]')
    expect(stoppedSummary?.textContent).toBe('已停止')
    expect(stoppedView.getAllByText('已停止')).toHaveLength(2)
  })
})
