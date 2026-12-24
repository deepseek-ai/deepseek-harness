import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { es, pt } from '../src/client/locales.ts'
// @vitest-environment jsdom
/** Trajectory ledger selection, details, status, and fold behavior. */

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { useState, type ComponentProps, type ReactNode } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type {
  ConversationPromptSnapshot, MessageImageLoader, MessageImagesOwnerProps,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { TrajectoryTable as LocalizedTrajectoryTable } from '../src/client/TrajectoryTable.tsx'
import { deriveTrajectoryLayout, type TrajectoryTurnModel } from '../src/client/layout.ts'
import { trajectoryRecordId, type TrajectoryCellProps } from '../src/client/trajectory-record.ts'
import { t, tZh } from './locale.client.ts'

const loadImage: MessageImageLoader = async () => 'blob:trajectory'
const renderNoImages: PropsRenderSlots<'conversation.trajectory.images'>['renderSlot'] = () => null

const RecordImages = ({ images }: MessageImagesOwnerProps) => (
  <div data-testid="record-images" data-count={images.length}>
    {images.map((image, index) => (
      <span
        key={index}
        data-attachment-id={'attachment' in image ? image.attachment.attachmentId : image.preview.url}
      />
    ))}
  </div>
)

async function imageSlotFixture() {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  await runtime.sessions.add({ id: 'trajectory-images' })
  const session = runtime.sessions.retainFor(runtime.ctx, brandString<SessionId>('trajectory-images'))
  type Seats = PropsRenderSlots<'conversation.trajectory.images'>
  const captured: { seats?: Seats; setContent?: (content: ReactNode) => void } = {}
  await runtime.root.declare({ 'conversation.trajectory.images': { kind: 'single', scope: 'session' } }, function TestRoot(props) {
    const [content, setContent] = useState<ReactNode>(null)
    captured.seats = props
    captured.setContent = setContent
    const { SessionProvider } = props
    return <SessionProvider session={session}>{content}</SessionProvider>
  })
  runtime.slots.register({ name: 'conversation.trajectory.images' }, RecordImages)
  const view = runtime.renderRoot()
  const { seats, setContent } = captured
  if (seats === undefined || setContent === undefined) throw new Error('trajectory image fixture root did not render')
  return {
    renderSlot: seats.renderSlot,
    render: (content: ReactNode) => {
      act(() => { setContent(content) })
      return view
    },
  }
}

type TableProps = ComponentProps<typeof LocalizedTrajectoryTable>

function TrajectoryTable(
  props: Omit<TableProps, 't' | 'renderSlot' | 'loadImage'>
    & Partial<Pick<TableProps, 'renderSlot' | 'loadImage'>>,
) {
  const inferred: Array<NonNullable<typeof props.requestNumbers>[number] & { firstIndex: number }> = []
  for (const turn of props.turns) {
    for (const group of turn.groups) {
      const step = /^Step (\d+)$/.exec(group.title)?.[1]
      const compaction = /^Compaction (\d+)$/.exec(group.title)?.[1]
      const firstIndex = group.cells[0]?.index ?? Number.MAX_SAFE_INTEGER
      if (compaction !== undefined) {
        inferred.push({
          turn: turn.turn,
          step: 0,
          seq: Number(compaction),
          group: group.title,
          number: 0,
          purpose: 'compaction',
          firstIndex,
        })
      } else if (step !== undefined && turn.turn !== null) {
        inferred.push({
          turn: turn.turn,
          step: Number(step),
          group: group.title,
          number: 0,
          firstIndex,
        })
      }
    }
  }
  const requestNumbers = props.requestNumbers ?? inferred
    .sort((left, right) => left.firstIndex - right.firstIndex)
    .map(({ firstIndex: _firstIndex, ...request }, index) => ({ ...request, number: index + 1 }))
  return (
    <LocalizedTrajectoryTable
      renderSlot={renderNoImages} loadImage={loadImage}
      {...props}
      requestNumbers={requestNumbers}
      t={t}
    />
  )
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
})

const TURNS: readonly TrajectoryTurnModel[] = [{
  turn: 1,
  groups: [{
    title: 'Step 1',
    description: '1.5s bash×2',
    cells: [
      {
        index: 1,
        kind: 'message',
        text: 'Checking files',
        outputDetail: 'Checking files',
        input: 10,
        output: 20,
        think: 5,
        timeSeconds: 1.5,
        assistantMetrics: {
          timingRecorded: true,
          stepStartTime: 1_000,
          firstTokenTime: 1_500,
          completedTime: 2_500,
          usageProvided: true,
          outputTokens: 20,
        },
      },
      {
        index: 2,
        kind: 'tool',
        text: 'bash · {"command":"pwd"}',
        inputDetail: '{"command":"pwd"}',
        timeSeconds: null,
      },
      {
        index: 3,
        kind: 'tool',
        text: 'bash · {"command":"false"}',
        inputDetail: '{"command":"false"}',
        outputDetail: 'ToolError: non_zero_exit',
        result: 'non_zero_exit',
        isError: true,
        timeSeconds: 0.2,
      },
    ],
  }],
}]

const FOLD_PROPS = {
  collapsedTurns: new Set<number>(),
  onToggleTurn: () => {},
  collapsedAssistants: new Set<string>(),
  onToggleAssistant: () => {},
  collapsedTools: new Set<string>(),
  onToggleTool: () => {},
}

describe('TrajectoryTable', () => {
  it('shows known standalone prompt text without a fabricated tool catalog or request options', () => {
    const turns = deriveTrajectoryLayout({
      nodes: [], partial: null, runningCalls: [],
      systemPrompts: [{ seq: 10, time: 10, turn: 2, step: 1, text: '# Known instructions', update: false }],
    }, t)
    expect(turns.flatMap(turn => turn.groups.flatMap(group => group.cells))).toMatchObject([
      { kind: 'system', text: 'Initial System Prompt', systemPromptDetail: '# Known instructions' },
    ])
    render(<TrajectoryTable turns={turns} {...FOLD_PROPS} />)
    fireEvent.click(screen.getByRole('row', { name: /SYSTEM/ }))
    expect(screen.getByRole('heading', { name: 'Known instructions' })).toBeTruthy()
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['System Prompt'])
  })

  it('presents a system update as source deltas plus tool changes, then the instructions in force and the tool catalog', () => {
    const config = { provider: 'test', model: 'test' }
    const bash = { name: 'bash', description: 'Run a command', parameters: { type: 'object' } }
    const read = { name: 'read', description: 'Read a file', parameters: { type: 'object' } }
    const write = { name: 'write', description: 'Write a file', parameters: { type: 'object' } }
    const previous = {
      config, system: 'Identity.\n\nPlan mode is on.', tools: [bash, read],
      sections: [
        { name: 'harness:identity', order: 0, text: 'Identity.' },
        { name: 'plan:status', order: 5, text: 'Plan mode is on.' },
        { name: 'tool:bash', order: 9, text: 'Use bash.' },
      ],
    }
    const prompt = {
      config, system: 'Identity.\n\nPlan mode is on.\n\nThe plan status changed.\n\nPlan mode is off.', tools: [read, write],
      sections: [
        { name: 'harness:identity', order: 0, text: 'Identity.' },
        { name: 'memo', order: 3, text: '' },
        { name: 'plan:status', order: 5, text: 'Plan mode is off.' },
      ],
    }
    const message = {
      reset: true,
      notices: ['Earlier guidance is superseded.'],
      changes: [
        { name: 'plan:status', change: 'updated' as const, text: 'Plan mode is off.', notices: ['The plan status changed.'] },
        { name: 'harness:identity', change: 'unchanged' as const, text: 'Identity.', notices: [] },
        { name: 'tool:bash', change: 'removed' as const, text: '', notices: [] },
      ],
    }
    const request = {
      purpose: 'assistant' as const, turn: 1, step: 2, startSeq: 7, startedAt: 7, completedAt: 9, status: 'complete' as const,
      prompt,
    }
    const layout = (change: Record<string, unknown>, value: ConversationPromptSnapshot = prompt) => deriveTrajectoryLayout({
      nodes: [], partial: null, runningCalls: [],
      requests: [{ ...request, prompt: value, promptChange: { seq: 8, time: 8, kind: 'system-and-tools', ...change } }],
    }, t)
    const turns = layout({ previous, message })
    expect(turns.flatMap(turn => turn.groups.flatMap(group => group.cells)).find(cell => cell.kind === 'system'))
      .toMatchObject({ promptMessageDetail: message, previousPromptDetail: previous })
    const view = render(<TrajectoryTable turns={turns} {...FOLD_PROPS} />)
    fireEvent.click(screen.getByRole('row', { name: /SYSTEM/ }))
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Update', 'System Prompt', 'Tools'])
    const sources = () => [...view.container.querySelectorAll('[data-prompt-source]')].map(source => source.textContent)
    const groups = () => screen.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)

    expect(groups()).toEqual(['System message updates', 'Added tools', 'Removed tools'])
    expect(sources()).toEqual([
      'plan:statusUpdatedThe plan status changed.Plan mode is off.',
      'harness:identityUnchangedIdentity.',
      'tool:bashRemoved',
    ])
    expect(screen.getByText('Replaces all earlier instructions')).toBeTruthy()
    expect(screen.getByText('Earlier guidance is superseded.')).toBeTruthy()
    const toolNames = (heading: string) => [...screen.getByRole('heading', { level: 3, name: heading })
      .parentElement!.querySelectorAll('summary')].map(summary => summary.textContent)
    expect(toolNames('Added tools')).toEqual(['writeWrite a file'])
    expect(toolNames('Removed tools')).toEqual(['bashRun a command'])

    fireEvent.click(screen.getByRole('tab', { name: 'System Prompt' }))
    expect(screen.getByText(/Instructions in effect at this point/)).toBeTruthy()
    expect(sources()).toEqual(['harness:identityIdentity.', 'plan:statusPlan mode is off.'])
    fireEvent.click(screen.getByRole('tab', { name: 'Tools' }))
    expect([...view.container.querySelectorAll('summary')].map(summary => summary.textContent))
      .toEqual(['readRead a file', 'writeWrite a file'])
    cleanup()

    // A rebuilt prompt presents only its tool changes, and none when the tools are unchanged.
    const rebuilt = render(<TrajectoryTable turns={layout({ previous, rebuilt: true, message })} {...FOLD_PROPS} />)
    fireEvent.click(screen.getByRole('row', { name: /SYSTEM/ }))
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Update', 'System Prompt', 'Tools'])
    expect(groups()).toEqual(['Added tools', 'Removed tools'])
    fireEvent.click(screen.getByRole('tab', { name: 'System Prompt' }))
    // It was sent as shown, so it carries no note about incremental delivery.
    expect(screen.queryByText(/Instructions in effect at this point/)).toBeNull()
    expect([...rebuilt.container.querySelectorAll('[data-prompt-source]')].map(source => source.textContent))
      .toEqual(['harness:identityIdentity.', 'plan:statusPlan mode is off.'])
    cleanup()
    render(<TrajectoryTable turns={layout({ previous: { ...previous, tools: prompt.tools }, rebuilt: true })} {...FOLD_PROPS} />)
    fireEvent.click(screen.getByRole('row', { name: /SYSTEM/ }))
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['System Prompt', 'Tools'])
    cleanup()

    // A catalog that only changed order says so instead of leaving the Update tab blank.
    render(<TrajectoryTable turns={layout({ previous: { ...prompt, tools: [write, read] } })} {...FOLD_PROPS} />)
    fireEvent.click(screen.getByRole('row', { name: /SYSTEM/ }))
    expect(screen.getByText('Only the order of the tools changed.')).toBeTruthy()
    expect(screen.queryAllByRole('heading', { level: 3 })).toEqual([])
    cleanup()

    // Per-source instructions decide emptiness: sources that are all blank leave no prompt.
    render(<TrajectoryTable turns={layout({ previous }, { ...prompt, sections: [{ name: 'memo', order: 3, text: '' }] })} {...FOLD_PROPS} />)
    fireEvent.click(screen.getByRole('row', { name: /SYSTEM/ }))
    fireEvent.click(screen.getByRole('tab', { name: 'System Prompt' }))
    expect(screen.getByText('No system prompt in this request')).toBeTruthy()
    cleanup()

    // Without section metadata, the update diffs the retained prompt text and the System Prompt tab shows it whole.
    const { sections: _previousSections, ...legacyPrevious } = previous
    const { sections: _promptSections, ...legacyPrompt } = prompt
    const legacyTurns = layout({ previous: { ...legacyPrevious, tools: prompt.tools } }, legacyPrompt)
    const legacy = render(<TrajectoryTable turns={legacyTurns} {...FOLD_PROPS} />)
    fireEvent.click(screen.getByRole('row', { name: /SYSTEM/ }))
    expect(groups()).toEqual(['System message updates'])
    expect(legacy.container.textContent).toContain('+Plan mode is off.')
    fireEvent.click(screen.getByRole('tab', { name: 'System Prompt' }))
    expect(screen.queryByText(/Instructions in effect at this point/)).toBeNull()
    expect(legacy.container.querySelector('[data-prompt-source]')).toBeNull()
    cleanup()

    // An empty prompt without section metadata keeps its placeholder.
    render(<TrajectoryTable turns={layout({ previous }, { ...legacyPrompt, system: '' })} {...FOLD_PROPS} />)
    fireEvent.click(screen.getByRole('row', { name: /SYSTEM/ }))
    fireEvent.click(screen.getByRole('tab', { name: 'System Prompt' }))
    expect(screen.getByText('No system prompt in this request')).toBeTruthy()
  })

  it('presents a standalone prompt update without a loaded request header by source, with no tool catalog', () => {
    const message = { reset: false, notices: [], changes: [{ name: 'plan:status', change: 'updated' as const, text: 'off', notices: [] }] }
    const turns = deriveTrajectoryLayout({
      nodes: [], partial: null, runningCalls: [],
      systemPrompts: [{
        seq: 10, time: 10, turn: 2, step: 1, text: 'on\n\noff', update: true, message,
        sections: [{ name: 'plan:status', order: 5, text: 'off' }],
      }],
    }, t)
    const view = render(<TrajectoryTable turns={turns} {...FOLD_PROPS} />)
    fireEvent.click(screen.getByRole('row', { name: /SYSTEM/ }))
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Update', 'System Prompt'])
    expect(screen.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)).toEqual(['System message updates'])
    fireEvent.click(screen.getByRole('tab', { name: 'System Prompt' }))
    expect([...view.container.querySelectorAll('[data-prompt-source]')].map(source => source.textContent))
      .toEqual(['plan:statusoff'])
  })

  it('shows a muted placeholder for an assistant response containing only tool calls', () => {
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{
        title: 'Step 1',
        cells: [{
          index: 1,
          kind: 'message',
          text: 'Tool call only',
          sourceBlocks: [{
            type: 'tool-call', content: '{}', callId: 'call-1', toolName: 'read',
          }],
          timeSeconds: 1,
        }],
      }],
    }]

    render(<TrajectoryTable turns={turns} {...FOLD_PROPS} />)

    expect(screen.getByText('(tool call only)')).toBeTruthy()
  })

  it('localizes the summary for folded Assistant tool calls', () => {
    const assistant = TURNS[0]!.groups[0]!.cells[0]!
    render(
      <LocalizedTrajectoryTable
        t={tZh}
        renderSlot={renderNoImages} loadImage={loadImage}
        turns={TURNS}
        collapsedTurns={new Set<number>()}
        onToggleTurn={() => {}}
        collapsedAssistants={new Set([trajectoryRecordId(assistant)])}
        onToggleAssistant={() => {}}
        collapsedTools={new Set()}
        onToggleTool={() => {}}
      />,
    )

    expect(screen.getByText('2 个工具调用 · bash')).toBeTruthy()
  })

  it('shows assistant timing facts after keyboard selection', () => {
    render(<TrajectoryTable turns={TURNS} {...FOLD_PROPS} />)
    fireEvent.keyDown(screen.getByRole('row', { name: /ASSISTANT/ }), { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: 'Request Timing' }))

    expect(screen.getByText('500 ms')).toBeTruthy()
    expect(screen.getByText('1.00 s')).toBeTruthy()
    expect(screen.getByText('20.0 tok/s')).toBeTruthy()
  })

  it('shows a tool record Duration as exact milliseconds', () => {
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{
        title: 'Step 1',
        cells: [{
          index: 1,
          kind: 'tool',
          text: 'bash · {"command":"pwd"}',
          inputDetail: '{"command":"pwd"}',
          timeSeconds: 1.5,
        }],
      }],
    }]

    render(<TrajectoryTable turns={turns} {...FOLD_PROPS} />)
    fireEvent.click(screen.getByRole('row', { name: /TOOL/ }))

    expect(screen.getByText('1,500 ms', { selector: 'dd' })).toBeTruthy()
  })

  it('breaks output tokens into labeled reasoning and content rows', () => {
    render(<TrajectoryTable turns={TURNS} {...FOLD_PROPS} />)
    fireEvent.click(screen.getByRole('row', { name: /ASSISTANT/ }))

    expect(screen.getByText('Tokens')).toBeTruthy()
    expect(screen.getByText('20 tok')).toBeTruthy()
    expect(screen.getByText('Reasoning')).toBeTruthy()
    expect(screen.getByText('5 tok')).toBeTruthy()
    expect(screen.getByText('Content')).toBeTruthy()
    expect(screen.getByText('15 tok')).toBeTruthy()
  })

  it('marks Summary scroll regions for interaction-only scrollbar thumbs', () => {
    render(<TrajectoryTable turns={TURNS} {...FOLD_PROPS} />)
    fireEvent.click(screen.getByRole('row', { name: /ASSISTANT/ }))

    const panel = screen.getByRole('tabpanel')
    expect(panel.querySelectorAll('[data-summary-scroll-region]').length).toBeGreaterThan(1)

    fireEvent.click(screen.getByRole('tab', { name: 'Preview' }))
    expect(panel.querySelector('[data-summary-scroll-region]')).toBeNull()
  })

  it.each([
    { outputDetail: undefined, toolCall: false },
    { outputDetail: 'Visible answer', toolCall: false },
    { outputDetail: undefined, toolCall: true },
    { outputDetail: 'Visible answer', toolCall: true },
  ])('opens thinking with output=$outputDetail and toolCall=$toolCall', ({ outputDetail, toolCall }) => {
    const thinking = 'private chain '.repeat(1_000)
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{
        title: 'Step 1',
        cells: [{
          index: 1,
          kind: 'message',
          text: 'private chain…',
          thinkingDetail: thinking,
          ...(outputDetail === undefined ? {} : { outputDetail }),
          ...(toolCall ? { sourceBlocks: [{
            type: 'tool-call', content: '{}', callId: 'call-1', toolName: 'read',
          }] } : {}),
          timeSeconds: 1,
        }],
      }],
    }]
    render(<TrajectoryTable turns={turns} {...FOLD_PROPS} />)

    fireEvent.click(screen.getByRole('row', { name: /ASSISTANT/ }))
    fireEvent.click(screen.getByRole('tab', { name: 'Preview' }))
    const toggle = screen.getByRole('button', { name: 'Thinking' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.parentElement?.textContent?.length).toBeGreaterThan(thinking.length)

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(thinking)).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    expect(screen.getByRole('button', { name: 'Thinking' }).getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(screen.getByRole('tab', { name: 'Preview' }))
    fireEvent.click(screen.getByRole('button', { name: 'Thinking' }))
    expect(screen.getByRole('button', { name: 'Thinking' }).getAttribute('aria-expanded')).toBe('true')
  })

  it('renders thinking as compact Markdown while keeping answer typography separate', () => {
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{
        title: 'Step 1',
        cells: [{
          index: 1,
          kind: 'message',
          text: 'Answer',
          outputDetail: '# Answer heading\n\nAnswer body.',
          thinkingDetail: '# Thinking heading\n\nReasoning **emphasis**.',
          timeSeconds: 1,
        }],
      }],
    }]
    render(<TrajectoryTable turns={turns} {...FOLD_PROPS} />)
    fireEvent.click(screen.getByRole('row', { name: /ASSISTANT/ }))
    fireEvent.click(screen.getByRole('tab', { name: 'Preview' }))

    expect(screen.getByRole('heading', { name: 'Thinking heading' })
      .closest('[data-markdown-variant="compact"]')).not.toBeNull()
    expect(screen.getByText('emphasis').tagName).toBe('STRONG')
    expect(screen.getByRole('heading', { name: 'Answer heading' })
      .closest('[data-markdown-variant="compact"]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Thinking' }))
    expect(screen.queryByRole('heading', { name: 'Thinking heading' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Answer heading' })).toBeTruthy()
  })

  it('opens thinking on another record after collapsing the selected record', () => {
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{
        title: 'Step 1',
        cells: [1, 2].map(index => ({
          index, kind: 'message', text: `Answer ${index}`, outputDetail: `Answer ${index}`,
          thinkingDetail: `Reasoning ${index}`, timeSeconds: 1,
        })),
      }],
    }]
    render(<TrajectoryTable turns={turns} {...FOLD_PROPS} />)
    fireEvent.click(screen.getByRole('row', { name: /ASSISTANT, Answer 1/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Thinking' }))
    expect(screen.getByRole('button', { name: 'Thinking' }).getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(screen.getByRole('row', { name: /ASSISTANT, Answer 2/ }))
    expect(screen.getByRole('button', { name: 'Thinking' }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Reasoning 2')).toBeTruthy()
  })

  it('keeps raw HTML tags in a Markdown-derived context preview', () => {
    const html = [
      '<background-job-complete id="trajectory-ui-watch">',
      'Command: pnpm test',
      'Exit code: 0',
      '</background-job-complete>',
    ].join('\n')
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{
        title: 'Message',
        cells: [{
          index: 1,
          kind: 'context',
          text: '',
          inputDetail: html,
          timeSeconds: 0,
        }],
      }],
    }]

    render(<TrajectoryTable turns={turns} {...FOLD_PROPS} />)

    expect(screen.getByText(
      '<background-job-complete id="trajectory-ui-watch"> Command: pnpm test Exit code: 0 </background-job-complete>',
    )).toBeTruthy()
  })

  it('clears the selected row when ledger whitespace is clicked', () => {
    const onClearSelection = vi.fn()
    render(
      <TrajectoryTable
        turns={TURNS}
        {...FOLD_PROPS}
        onClearSelection={onClearSelection}
      />,
    )
    const row = screen.getByRole('row', { name: /ASSISTANT/ })
    fireEvent.click(row)

    expect(row.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('complementary', { name: 'Event details' })).toBeTruthy()

    const tablePane = screen.getByRole('table').parentElement
    expect(tablePane).not.toBeNull()
    fireEvent.click(tablePane as HTMLElement)

    expect(row.getAttribute('aria-selected')).toBe('false')
    expect(screen.queryByRole('complementary', { name: 'Event details' })).toBeNull()
    expect(onClearSelection).toHaveBeenCalledOnce()
  })

  it('keeps the selected record when older rows shift projection indexes', () => {
    const tail = (index: number): TrajectoryTurnModel => ({
      turn: 2,
      groups: [{
        title: 'Step 1',
        cells: [{
          index,
          kind: 'message',
          sourceSeq: 100,
          text: 'selected tail response',
          outputDetail: 'selected tail response detail',
          timeSeconds: 1,
        }],
      }],
    })
    const view = render(
      <TrajectoryTable turns={[tail(1)]} {...FOLD_PROPS} />,
    )
    fireEvent.click(screen.getByRole('row', { name: /selected tail response/ }))

    view.rerender(
      <TrajectoryTable
        turns={[{
          turn: 1,
          groups: [{
            title: 'Message',
            cells: [{
              index: 1,
              kind: 'user',
              sourceSeq: 1,
              text: 'older prompt',
              timeSeconds: 0,
            }],
          }],
        }, tail(2)]}
        {...FOLD_PROPS}
      />,
    )

    expect(screen.getByRole('row', { name: /selected tail response/ })
      .getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('selected tail response detail')).toBeTruthy()
  })

  it('keeps a selected request when prepending changes its display number', () => {
    const tail = (index: number): TrajectoryTurnModel => ({
      turn: 2,
      groups: [{
        title: 'Step 1',
        cells: [{
          index,
          kind: 'message',
          sourceSeq: 100,
          text: 'tail response',
          timeSeconds: 1,
        }],
      }],
    })
    const view = render(
      <TrajectoryTable turns={[tail(1)]} {...FOLD_PROPS} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Request #1' }))

    view.rerender(
      <TrajectoryTable
        turns={[{
          turn: 1,
          groups: [{
            title: 'Step 1',
            cells: [{
              index: 1,
              kind: 'message',
              sourceSeq: 1,
              text: 'older response',
              timeSeconds: 1,
            }],
          }],
        }, tail(2)]}
        {...FOLD_PROPS}
      />,
    )

    expect(screen.getByRole('button', { name: 'Request #2' })
      .getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('Request #2')).toBeTruthy()
  })

  it('keeps a selected request when its localized group label changes', () => {
    const turn = (group: string): TrajectoryTurnModel => ({
      turn: 1,
      groups: [{
        title: group,
        cells: [{
          index: 1,
          kind: 'message',
          sourceSeq: 10,
          text: 'response',
          timeSeconds: 1,
        }],
      }],
    })
    const request = (group: string) => [{
      turn: 1,
      step: 1,
      seq: 10,
      group,
      number: 1,
    }] as const
    const view = render(
      <TrajectoryTable turns={[turn('Step 1')]} requestNumbers={request('Step 1')} {...FOLD_PROPS} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Request #1' }))

    view.rerender(
      <TrajectoryTable turns={[turn('步骤 1')]} requestNumbers={request('步骤 1')} {...FOLD_PROPS} />,
    )

    expect(screen.getByRole('button', { name: 'Request #1' })
      .getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('Request #1')).toBeTruthy()
  })

  it('opens a request addressed from another view and acknowledges it once', () => {
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{ title: 'Step 1', cells: [{ index: 1, kind: 'message', sourceSeq: 10, text: 'response', timeSeconds: 1 }] }],
    }]
    const requests = [{ turn: 1, step: 1, seq: 10, group: 'Step 1', number: 1 }] as const
    const onInspectApplied = vi.fn()
    const onToggleTurn = vi.fn()
    const view = render(
      <TrajectoryTable turns={turns} requestNumbers={requests} {...FOLD_PROPS} collapsedTurns={new Set([1])}
        onToggleTurn={onToggleTurn} inspectRequest={{ turn: 1, step: 2 }} onInspectApplied={onInspectApplied} />,
    )
    // An unknown request stays pending without acknowledgement.
    expect(onInspectApplied).not.toHaveBeenCalled()

    const focus = { turn: 1, step: 1 }
    view.rerender(
      <TrajectoryTable turns={turns} requestNumbers={requests} {...FOLD_PROPS}
        inspectRequest={focus} onInspectApplied={onInspectApplied} />,
    )
    expect(screen.getByRole('button', { name: 'Request #1' }).getAttribute('aria-pressed')).toBe('true')
    expect(onInspectApplied).toHaveBeenCalledOnce()
    view.rerender(
      <TrajectoryTable turns={turns} requestNumbers={requests} {...FOLD_PROPS}
        inspectRequest={focus} onInspectApplied={onInspectApplied} />,
    )
    expect(onInspectApplied).toHaveBeenCalledOnce()
  })

  it('expands a folded turn before opening its addressed request', () => {
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{ title: 'Step 1', cells: [{ index: 1, kind: 'message', sourceSeq: 10, text: 'response', timeSeconds: 1 }] }],
    }]
    const requests = [{ turn: 1, step: 1, seq: 10, group: 'Step 1', number: 1 }] as const
    const onToggleTurn = vi.fn()
    render(
      <TrajectoryTable turns={turns} requestNumbers={requests} {...FOLD_PROPS} collapsedTurns={new Set([1])}
        onToggleTurn={onToggleTurn} inspectRequest={{ turn: 1, step: 1 }} />,
    )
    expect(onToggleTurn).toHaveBeenCalledWith(1)
  })

  it('places the request boundary after leading steering input', () => {
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{
        title: 'Step 2',
        cells: [{
          index: 1,
          kind: 'user',
          sourceSeq: 3,
          text: 'change direction',
          timeSeconds: 0,
        }, {
          index: 2,
          kind: 'message',
          sourceSeq: 4,
          text: 'continued',
          timeSeconds: 1,
        }],
      }],
    }]

    render(<TrajectoryTable
      turns={turns}
      requestNumbers={[{
        seq: 2,
        turn: 1,
        step: 2,
        group: 'Step 2',
        number: 1,
      }]}
      {...FOLD_PROPS}
    />)

    const request = screen.getByRole('button', { name: 'Request #1' })
    expect(request.closest('tr')?.getAttribute('aria-label')).toContain('ASSISTANT')
  })

  it('follows appended records only while the ledger is already at the bottom', () => {
    const view = render(<TrajectoryTable turns={TURNS} {...FOLD_PROPS} />)
    const tablePane = screen.getByRole('table').parentElement as HTMLElement
    let scrollHeight = 200
    Object.defineProperties(tablePane, {
      clientHeight: { configurable: true, get: () => 100 },
      scrollHeight: { configurable: true, get: () => scrollHeight },
    })
    tablePane.scrollTop = 100
    fireEvent.scroll(tablePane)

    scrollHeight = 260
    view.rerender(
      <TrajectoryTable
        turns={[...TURNS, {
          turn: 2,
          groups: [{
            title: 'Step 1',
            cells: [{ index: 4, kind: 'message', text: 'new reply', timeSeconds: 0.1 }],
          }],
        }]}
        {...FOLD_PROPS}
      />,
    )
    expect(tablePane.scrollTop).toBe(260)

    tablePane.scrollTop = 20
    fireEvent.scroll(tablePane)
    scrollHeight = 320
    view.rerender(
      <TrajectoryTable
        turns={[...TURNS, {
          turn: 2,
          groups: [{
            title: 'Step 1',
            cells: [
              { index: 4, kind: 'message', text: 'new reply', timeSeconds: 0.1 },
              { index: 5, kind: 'tool', text: 'new tool', timeSeconds: 0.1 },
            ],
          }],
        }]}
        {...FOLD_PROPS}
      />,
    )
    expect(tablePane.scrollTop).toBe(20)
  })

  it('preserves the visible anchor when the last older page disables virtualization', async () => {
    let resolveOlder: ((advanced: boolean) => void) | undefined
    const older = new Promise<boolean>((resolve) => { resolveOlder = resolve })
    const onLoadOlder = vi.fn(() => older)
    const view = render(
      <TrajectoryTable
        turns={TURNS}
        {...FOLD_PROPS}
        historyStartSeq={1}
        hasOlderRecords
        onLoadOlder={onLoadOlder}
      />,
    )
    const tablePane = screen.getByRole('table').parentElement as HTMLElement
    let scrollHeight = 200
    Object.defineProperties(tablePane, {
      clientHeight: { configurable: true, get: () => 100 },
      scrollHeight: { configurable: true, get: () => scrollHeight },
    })
    tablePane.scrollTop = 0
    fireEvent.scroll(tablePane)
    fireEvent.scroll(tablePane)

    await waitFor(() => { expect(onLoadOlder).toHaveBeenCalledOnce() })
    expect(screen.getByRole('status').textContent).toContain('Loading earlier history…')
    resolveOlder?.(true)
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe('')
    })
    scrollHeight = 260
    view.rerender(
      <TrajectoryTable
        turns={[{
          turn: 0,
          groups: [{
            title: 'Step 1',
            cells: [{ index: 0, kind: 'user', text: 'older prompt', timeSeconds: 0 }],
          }],
        }, ...TURNS]}
        {...FOLD_PROPS}
        historyStartSeq={0}
        onLoadOlder={onLoadOlder}
      />,
    )

    expect(tablePane.scrollTop).toBe(60)
  })

  it('keeps an idle older-history control as the first row until paging completes', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600)
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value: vi.fn(),
    })
    let resolveOlder: ((advanced: boolean) => void) | undefined
    const older = new Promise<boolean>((resolve) => { resolveOlder = resolve })
    const onLoadOlder = vi.fn(() => older)
    const view = render(
      <TrajectoryTable
        turns={TURNS}
        {...FOLD_PROPS}
        hasOlderRecords
        onLoadOlder={onLoadOlder}
      />,
    )

    const table = screen.getByRole('table')
    const loadButton = screen.getByRole('button', { name: 'Load earlier history' })
    const loadRow = table.querySelector('tbody > tr:first-child')
    expect(loadRow?.contains(loadButton)).toBe(true)
    expect(loadRow?.getAttribute('aria-rowindex')).toBe('1')
    expect(screen.getByRole('status').textContent).toBe('')
    expect(table.getAttribute('aria-rowcount')).toBe('4')
    expect((await screen.findByRole('row', { name: /ASSISTANT/ })).getAttribute('aria-rowindex'))
      .toBe('2')

    fireEvent.click(loadButton)
    expect(onLoadOlder).toHaveBeenCalledOnce()
    expect(loadButton.hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('status').textContent).toBe('Loading earlier history…')
    expect(screen.getByRole('button', { name: 'Loading earlier history…' }).querySelector('[data-state="ongoing"]')).not.toBeNull()

    resolveOlder?.(false)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Load earlier history' })
        .hasAttribute('disabled')).toBe(false)
    })

    view.rerender(
      <TrajectoryTable turns={TURNS} {...FOLD_PROPS} />,
    )
    expect(screen.queryByRole('button', { name: 'Load earlier history' })).toBeNull()
    expect(table.getAttribute('aria-rowcount')).toBe('3')
  })

  it('reflects an older page started outside the ledger in the persistent control', () => {
    render(
      <TrajectoryTable
        turns={TURNS}
        {...FOLD_PROPS}
        hasOlderRecords
        olderHistoryLoading
        onLoadOlder={vi.fn(async () => true)}
      />,
    )

    expect(screen.getByRole('button', { name: 'Loading earlier history…' })
      .hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('status').textContent).toBe('Loading earlier history…')
  })

  it('covers the ledger while the initial tail is loading', () => {
    const view = render(
      <TrajectoryTable turns={TURNS} {...FOLD_PROPS} historyLoading />,
    )

    expect(screen.getByRole('status').textContent).toContain('Loading trajectory…')
    expect(screen.getByRole('status').querySelector('[data-state="ongoing"]')).not.toBeNull()
    expect(screen.getByRole('table').getAttribute('data-scroll-ready')).toBeNull()

    view.rerender(<TrajectoryTable turns={TURNS} {...FOLD_PROPS} />)

    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByRole('table').getAttribute('data-scroll-ready')).toBe('true')
  })

  it('keeps a paged tail virtualized before its loaded window crosses the row threshold', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600)
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value: vi.fn(),
    })
    const view = render(
      <TrajectoryTable turns={TURNS} {...FOLD_PROPS} hasOlderRecords />,
    )

    await waitFor(() => {
      expect(view.container.querySelector('tr[data-virtual-position]')).toBeTruthy()
    })
  })

  it('mounts only the visible window for a long ledger', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600)
    const scrollTo = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value: scrollTo,
    })
    const cells = Array.from({ length: 500 }, (_, index) => ({
      index: index + 1,
      kind: 'context' as const,
      text: `Context ${index + 1}`,
      timeSeconds: 0,
    }))
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{ title: 'Context', cells }],
    }]
    const view = render(<TrajectoryTable turns={turns} {...FOLD_PROPS} />)

    await waitFor(() => {
      expect(view.container.querySelectorAll('tr[data-virtual-position]').length)
        .toBeGreaterThan(0)
    })
    expect(view.container.querySelectorAll('tr[data-virtual-position]').length)
      .toBeLessThan(cells.length)
    expect(screen.getByRole('table').getAttribute('aria-rowcount')).toBe('500')
    expect(view.container.querySelector('tr[data-trajectory-row-key]')
      ?.getAttribute('aria-rowindex')).toBe('1')
    expect(scrollTo).toHaveBeenCalled()
    expect(view.container.querySelector('tr[data-virtual-spacer="bottom"]')).toBeTruthy()
    expect(screen.getByText('Context 1')).toBeTruthy()
    expect(screen.queryByText('Context 500')).toBeNull()

    const tablePane = screen.getByRole('table').parentElement as HTMLElement
    tablePane.scrollTop = 9_000
    fireEvent.scroll(tablePane)
    await waitFor(() => {
      expect(Number(view.container.querySelector(
        'tr[data-virtual-position]',
      )?.getAttribute('data-virtual-position'))).toBeGreaterThan(0)
    })
    expect(view.container.querySelector('tr[data-virtual-spacer="top"]')).toBeTruthy()
    expect(screen.queryByText('Context 1')).toBeNull()
  })

  it('does not re-scroll a virtual ledger when streaming only changes row content', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600)
    const scrollTo = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value: scrollTo,
    })
    const cells = Array.from({ length: 500 }, (_, index) => ({
      index: index + 1,
      kind: 'context' as const,
      sourceSeq: index + 1,
      text: `Context ${index + 1}`,
      timeSeconds: 0,
    }))
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{ title: 'Context', cells }],
    }]
    const view = render(
      <TrajectoryTable
        turns={turns}
        {...FOLD_PROPS}
      />,
    )
    await waitFor(() => {
      expect(view.container.querySelector('tr[data-virtual-position]')).toBeTruthy()
    })
    scrollTo.mockClear()

    view.rerender(
      <TrajectoryTable
        turns={turns}
        streamingCells={[{ ...cells[0]!, text: 'Context 1 streaming update' }]}
        {...FOLD_PROPS}
      />,
    )

    expect(scrollTo).not.toHaveBeenCalled()
    expect(screen.getByText('Context 1 streaming update')).toBeTruthy()
  })

  it('keeps the virtual tail reachable with collapsed-summary row heights', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600)
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value: vi.fn(),
    })
    const turns: readonly TrajectoryTurnModel[] = Array.from(
      { length: 101 },
      (_, index) => ({
        turn: index + 1,
        groups: [{
          title: 'Step 1',
          cells: [
            {
              index: index * 2 + 1,
              kind: 'message' as const,
              sourceSeq: index * 2 + 1,
              text: `Message ${index + 1}`,
              timeSeconds: 1,
            },
            {
              index: index * 2 + 2,
              kind: 'tool' as const,
              callId: `call-${index + 1}`,
              text: `Tool ${index + 1}`,
              timeSeconds: 1,
            },
          ],
        }],
      }),
    )
    const collapsedTurns = new Set(turns.flatMap(turn =>
      turn.turn === null ? [] : [turn.turn]))
    const view = render(
      <TrajectoryTable
        turns={turns}
        {...FOLD_PROPS}
        collapsedTurns={collapsedTurns}
      />,
    )
    const tablePane = screen.getByRole('table').parentElement as HTMLElement
    tablePane.scrollTop = 5_000
    fireEvent.scroll(tablePane)

    await waitFor(() => {
      expect(view.container.querySelector('tr[data-virtual-position="201"]')).toBeTruthy()
    })
  })

  it('keeps running and failure semantics distinct from record roles', () => {
    const view = render(<TrajectoryTable turns={TURNS} {...FOLD_PROPS} />)
    expect(view.container.querySelector('tr[data-kind="tool"][data-running="true"]')).toBeTruthy()
    expect(view.container.querySelector('tr[data-kind="tool"][data-error="true"]')).toBeTruthy()

    fireEvent.click(screen.getByRole('row', { name: /TOOL, bash \{"command":"pwd"\}/ }))
    expect(screen.getByText('Pending')).toBeTruthy()
    fireEvent.click(screen.getByRole('row', { name: /TOOL, bash \{"command":"false"\}/ }))
    expect(screen.getByText('Failed')).toBeTruthy()
    expect(screen.getByText('Failed').className).toContain('error')
    fireEvent.click(screen.getByRole('tab', { name: 'Result' }))
    const errorResult = screen.getByText('ToolError: non_zero_exit')
    expect(errorResult.closest('[class*="errorPayload"]')).toBeTruthy()
  })

  it('does not expose a request placeholder as a completed assistant result', () => {
    const turns = deriveTrajectoryLayout({
      nodes: [], partial: null, runningCalls: [],
      requests: [{
        purpose: 'assistant', startSeq: 2, turn: 1, step: 1,
        startedAt: 2_000, completedAt: null, status: 'running',
      }],
    }, t)
    render(<TrajectoryTable turns={turns} requestNumbers={[{
      turn: 1, step: 1, seq: 2, group: 'Step 1', number: 1,
      status: 'running', startedAt: 2_000, completedAt: null,
    }]} {...FOLD_PROPS} />)

    fireEvent.click(screen.getByRole('button', { name: 'Request #1' }))
    expect(screen.getByText('Pending')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Assistant Message' })).toBeNull()
    expect(screen.queryByText('Completed')).toBeNull()
  })

  it.each([false, true])('places the request separator after input and prompt rows (waiting: %s)', (waiting) => {
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 2,
      groups: [{
        title: 'Step 1',
        cells: [
          { index: 1, kind: 'user', text: 'Continue', timeSeconds: 0 },
          { index: 2, kind: 'context', text: 'Tool added: search', timeSeconds: 0 },
          { index: 3, kind: 'system', text: 'Tools Updated', timeSeconds: 0 },
          { index: 4, kind: 'message', text: waiting ? '' : 'Answer', requestOnly: waiting, timeSeconds: 0 },
        ],
      }],
    }]
    const view = render(<TrajectoryTable turns={turns} {...FOLD_PROPS} />)
    const rows = [...view.container.querySelectorAll('tr[data-kind]')]
    const requestRow = screen.getByRole('button', { name: 'Request #1' }).closest('tr')
    expect(rows.indexOf(requestRow!)).toBe(3)
    expect(screen.getByRole('row', { name: 'SYSTEM, Tools Updated' }).contains(requestRow)).toBe(false)
  })

  it('marks failed requests and lays coincident request markers left to right', () => {
    const turns: readonly TrajectoryTurnModel[] = [
      {
        turn: 1,
        groups: [{
          title: 'Step 1',
          cells: [{
            index: 1,
            kind: 'message',
            text: '',
            requestOnly: true,
            isError: true,
            timeSeconds: 0.1,
          }],
        }],
      },
      {
        turn: 2,
        groups: [{
          title: 'Step 1',
          cells: [{
            index: 2,
            kind: 'message',
            text: '',
            requestOnly: true,
            isError: true,
            timeSeconds: 0.1,
          }],
        }],
      },
      {
        turn: 3,
        groups: [{
          title: 'Step 1',
          cells: [{
            index: 3,
            kind: 'message',
            text: 'Recovered response',
            timeSeconds: 0.1,
          }],
        }],
      },
    ]
    render(<TrajectoryTable turns={turns} {...FOLD_PROPS} />)

    const failed = screen.getByRole('button', { name: 'Request #1' })
    const retry = screen.getByRole('button', { name: 'Request #2' })
    const recovered = screen.getByRole('button', { name: 'Request #3' })
    expect(failed.getAttribute('data-request-status')).toBe('error')
    expect(failed.getAttribute('data-request-run-index')).toBe('0')
    expect(failed.style.getPropertyValue('--request-boundary-offset')).toBe('0px')
    expect(retry.getAttribute('data-request-run-index')).toBe('1')
    expect(retry.style.getPropertyValue('--request-boundary-offset')).toBe('8px')
    expect(recovered.getAttribute('data-request-run-index')).toBe('2')
    expect(recovered.style.getPropertyValue('--request-boundary-offset')).toBe('16px')
  })

  it.each([
    ['English', t, 'Pending', 'Completed', 'Failed', 'Last attempt error', 'Error'],
    ['Chinese', tZh, '等待中', '已完成', '失败', '上次尝试错误', '错误'],
  ] as const)('distinguishes retry history from the current request status in %s', (
    _locale, translate, pending, completed, failed, lastAttemptError, error,
  ) => {
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{ title: 'Step 1', cells: [{
        index: 1, kind: 'message', text: 'response', timeSeconds: null,
      }] }],
    }]
    const table = (status: 'running' | 'complete' | 'error') => (
      <LocalizedTrajectoryTable
        turns={turns} {...FOLD_PROPS} t={translate} renderSlot={renderNoImages} loadImage={loadImage}
        requestNumbers={[{
          turn: 1, step: 1, group: 'Step 1', number: 1, status,
          error: 'upstream 503', errorCode: 'SERVER', retry: 1, maxRetries: 2,
        }]}
      />
    )
    const view = render(table('running'))
    fireEvent.click(screen.getByRole('button', { name: translate('request.label', { request: 1 }) }))
    const panel = within(screen.getByRole('tabpanel'))
    expect(panel.getByText(pending)).toBeTruthy()
    expect(panel.getByText(lastAttemptError)).toBeTruthy()
    expect(panel.queryByText(error, { exact: true })).toBeNull()
    expect(panel.getByText('upstream 503').className).not.toContain('error')

    view.rerender(table('complete'))
    expect(panel.getByText(completed)).toBeTruthy()
    expect(panel.getByText(lastAttemptError)).toBeTruthy()
    expect(panel.queryByText(error, { exact: true })).toBeNull()
    expect(panel.getByText(translate('request.retryProgress', { retry: 1, maximum: 2 }))).toBeTruthy()
    expect(panel.getByText('upstream 503').className).not.toContain('error')

    view.rerender(table('error'))
    expect(panel.getByText(failed)).toBeTruthy()
    expect(panel.getByText(error, { exact: true })).toBeTruthy()
    expect(panel.queryByText(lastAttemptError)).toBeNull()
    expect(panel.getByText('upstream 503').className).toContain('error')
  })

  it.each([
    ['AUTH', 'API key is invalid'],
    ['ACCOUNT_TOKEN_INVALID', 'Your DeepSeek sign-in has expired'],
  ])('localizes a sanitized %s request failure from its stable code', (errorCode, copy) => {
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{
        title: 'Step 1',
        cells: [{
          index: 1,
          kind: 'message',
          text: '',
          requestOnly: true,
          isError: true,
          timeSeconds: 0.1,
        }],
      }],
    }]
    render(
      <TrajectoryTable
        turns={turns}
        requestNumbers={[{
          turn: 1,
          step: 1,
          seq: 1,
          group: 'Step 1',
          number: 1,
          status: 'error',
          error: '',
          errorCode,
        }]}
        {...FOLD_PROPS}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Request #1' }))
    expect(screen.getByText(copy)).toBeTruthy()
  })

  it('shows the custom role tooltip only from the responsive icon', () => {
    const view = render(<TrajectoryTable turns={TURNS} {...FOLD_PROPS} />)
    const toolTag = view.container.querySelector<HTMLElement>('[data-role-kind="tool"]')
    const toolIcon = toolTag?.querySelector<HTMLElement>('[data-role-icon="wrench"]')

    expect(toolTag).not.toBeNull()
    expect(toolTag?.getAttribute('title')).toBeNull()
    expect(toolIcon).toBeTruthy()

    fireEvent.pointerEnter(toolTag as HTMLElement)
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.pointerEnter(toolIcon as HTMLElement)
    const tooltip = screen.getByRole('tooltip')
    expect(tooltip.textContent).toBe('TOOL')
    expect(tooltip.getAttribute('data-side')).toBe('right')
    fireEvent.pointerLeave(toolIcon as HTMLElement)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('uses information and compression glyphs for injected and compacted context', () => {
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{
        title: 'Context',
        cells: [
          { index: 1, kind: 'context', text: 'Workspace context', timeSeconds: 0 },
          { index: 2, kind: 'compacted', text: 'Compacted history', timeSeconds: 0 },
        ],
      }],
    }]
    const view = render(<TrajectoryTable turns={turns} {...FOLD_PROPS} />)

    expect(view.container.querySelector(
      '[data-role-kind="context"] [data-role-icon="information"]',
    )).toBeTruthy()
    expect(view.container.querySelector(
      '[data-role-kind="compacted"] [data-role-icon="compacted"]',
    )).toBeTruthy()
  })

  it('keeps a compact turn label available for narrow layouts', () => {
    render(<TrajectoryTable turns={TURNS} {...FOLD_PROPS} />)
    const turnLabel = screen.getByLabelText('Turn 1')

    expect(turnLabel.textContent).toContain('Turn 1')
    expect(turnLabel.textContent).toContain('#1')
  })

  it.each([null, false, 0, '', { answer: 42 }])('shows raw value %j above rendered output and releases it across selections', (value) => {
    const turns: readonly TrajectoryTurnModel[] = [{ turn: 1, groups: [{ title: 'Step 1', cells: [
      { index: 1, kind: 'tool', text: 'recorded', outputDetail: 'rendered answer', resultSeq: 42, timeSeconds: 0.1 },
      { index: 2, kind: 'subtool', text: 'historical', outputDetail: 'old answer', timeSeconds: 0.1 },
    ] }] }]
    const dispose = vi.fn()
    const watchToolResult = vi.fn<NonNullable<TableProps['watchToolResult']>>((_seq, publish) => {
      publish(value)
      return dispose
    })
    const view = render(<TrajectoryTable turns={turns} {...FOLD_PROPS} watchToolResult={watchToolResult} />)
    fireEvent.click(screen.getByRole('row', { name: /recorded/ }))
    expect(watchToolResult).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('tab', { name: 'Result' }))
    const raw = screen.getByRole('region', { name: 'Raw result' })
    const rendered = screen.getByRole('region', { name: 'Rendered result' })
    expect(raw.compareDocumentPosition(rendered) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(raw.textContent).toContain(typeof value === 'object' && value !== null ? 'answer:' : JSON.stringify(value))
    expect(within(rendered).getByText('rendered answer')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Raw result' })).toBeNull()
    fireEvent.click(screen.getByRole('row', { name: /historical/ }))
    expect(dispose).toHaveBeenCalledOnce()
    expect(screen.getByText('Raw results are only available for live tool calls')).toBeTruthy()
    expect(screen.getByText('old answer')).toBeTruthy()
    fireEvent.click(screen.getByRole('row', { name: /recorded/ }))
    expect(screen.queryByText('Raw results are only available for live tool calls')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    expect(dispose).toHaveBeenCalledTimes(2)
    view.unmount()
  })

  it.each(['tool', 'subtool'] as const)('shows an in-flight PTC %s as running before retaining its failure output', (kind) => {
    const cell: TrajectoryCellProps = {
      index: 1, kind, text: 'pending-call', timeSeconds: null, toolName: 'run_code',
      inputDetail: JSON.stringify({ code: 'return 42', description: 'pending-call' }),
    }
    const turns = (current: TrajectoryCellProps): readonly TrajectoryTurnModel[] => [
      { turn: 1, groups: [{ title: 'Step 1', cells: [current] }] },
    ]
    const view = render(<TrajectoryTable turns={turns(cell)} {...FOLD_PROPS} />)
    fireEvent.click(screen.getByRole('row', { name: /pending-call/ }))
    fireEvent.click(screen.getByRole('tab', { name: 'Result' }))
    const raw = screen.getByRole('region', { name: 'Raw result' })
    expect(within(raw).getByText('Running…')).toBeTruthy()
    expect(within(raw).queryByText('Raw results are only available for live tool calls')).toBeNull()
    view.rerender(<TrajectoryTable turns={turns({
      ...cell, isError: true, outputDetail: 'Error: execution failed', timeSeconds: 0.1,
    })} {...FOLD_PROPS} />)
    expect(within(raw).getByText('Raw results are only available for live tool calls')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Rendered result' }).textContent).toContain('Error: execution failed')
  })

  it('keeps rendered output visible when the raw value unloads and ignores stale callbacks', () => {
    const callbacks: ((value: JsonValue | undefined) => void)[] = []
    const dispose = vi.fn()
    const watchToolResult: NonNullable<TableProps['watchToolResult']> = (_seq, publish) => {
      callbacks.push(publish)
      publish({ live: true })
      return dispose
    }
    const turns: readonly TrajectoryTurnModel[] = [{ turn: 1, groups: [{ title: 'Step 1', cells: [
      { index: 1, kind: 'tool', text: 'live result', outputDetail: 'rendered', resultSeq: 42, timeSeconds: 0.1 },
      { index: 2, kind: 'tool', text: 'historical result', outputDetail: 'historical', timeSeconds: 0.1 },
    ] }] }]
    render(<TrajectoryTable turns={turns} {...FOLD_PROPS} watchToolResult={watchToolResult} />)
    fireEvent.click(screen.getByRole('row', { name: /live result/ }))
    fireEvent.click(screen.getByRole('tab', { name: 'Result' }))
    expect(screen.getByRole('region', { name: 'Raw result' }).textContent).toContain('live:')
    act(() => { callbacks[0]?.(undefined) })
    expect(screen.getByText('Raw results are only available for live tool calls')).toBeTruthy()
    expect(screen.getByText('rendered')).toBeTruthy()
    fireEvent.click(screen.getByRole('row', { name: /historical result/ }))
    expect(dispose).toHaveBeenCalledOnce()
    act(() => { callbacks[0]?.({ live: true }) })
    expect(screen.getByText('Raw results are only available for live tool calls')).toBeTruthy()
    expect(screen.getByText('historical')).toBeTruthy()
  })

  it('keeps both result sections when rendered JSON equals the raw value', () => {
    const turns: readonly TrajectoryTurnModel[] = [{ turn: 1, groups: [{ title: 'Step 1', cells: [{
      index: 1, kind: 'tool', text: 'json-result', outputDetail: '{"answer":42}', resultSeq: 42, timeSeconds: 0.1,
      outputBlocks: [{ type: 'text', content: '{"answer":42}' }],
    }] }] }]
    const watchToolResult: NonNullable<TableProps['watchToolResult']> = (_seq, publish) => {
      publish({ answer: 42 })
      return () => {}
    }
    render(<TrajectoryTable turns={turns} {...FOLD_PROPS} watchToolResult={watchToolResult} />)
    fireEvent.click(screen.getByRole('row', { name: /json-result/ }))
    fireEvent.click(screen.getByRole('tab', { name: 'Result' }))
    for (const name of ['Raw result', 'Rendered result']) {
      const section = within(screen.getByRole('region', { name }))
      expect(section.getByRole('tree').textContent).toContain('answer:42')
      expect(section.queryAllByRole('button')).toHaveLength(0)
    }
  })

  it('renders a single-text JSON tool result as a JSON tree', () => {
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{
        title: 'Step 1',
        cells: [{
          index: 1,
          kind: 'tool',
          text: 'read {"path":"result.json"}',
          outputDetail: '{"value":1,"nested":{"ok":true}}',
          outputBlocks: [{
            type: 'text',
            content: '{"value":1,"nested":{"ok":true}}',
          }],
          timeSeconds: 0.1,
        }],
      }],
    }]

    render(<TrajectoryTable turns={turns} {...FOLD_PROPS} />)
    fireEvent.click(screen.getByRole('row', { name: /TOOL/ }))
    fireEvent.click(screen.getByRole('tab', { name: 'Result' }))

    expect(screen.getByRole('tree', { name: 'Result JSON' })).toBeTruthy()
    expect(screen.getByText('value:')).toBeTruthy()
  })

  it.each([['English', t, 'Attachments', 'Image 1', 'Summary', 'Preview', 'Raw'],
    ['Chinese', tZh, '附件', '图片 1', '概述', '预览', '原始内容']] as const)(
    'keeps mixed attachments ordered and raw fields complete in %s',
    async (_locale, translate, listLabel, imageLabel, summaryTab, previewTab, rawTab) => {
      const attachment = {
        attachmentId: brandString<AttachmentId>(`sha256:${'a'.repeat(64)}`),
        mediaType: 'image/png' as const,
        bytes: 68,
        width: 40,
        height: 800,
        originalDimensions: { width: 400, height: 8000 },
      }
      const file = {
        attachmentId: brandString<AttachmentId>(`sha256:${'b'.repeat(64)}`),
        name: `${'long-filename-'.repeat(12)}.txt`,
        bytes: 0,
      }
      const content = [
        { type: 'text' as const, text: '**before**' },
        { type: 'image' as const, attachment },
        { type: 'text' as const, text: 'after' },
        { type: 'file' as const, attachment: file },
        { type: 'image' as const, attachment },
      ]
      const turns = deriveTrajectoryLayout({
        nodes: [{ kind: 'user', seq: 1, time: 1000, source: { kind: 'user' }, content }],
        partial: null,
        runningCalls: [],
      }, translate)
      const { render, renderSlot: slotRenderer } = await imageSlotFixture()
      const renderSlot = vi.fn((name: 'conversation.trajectory.images', owner: object) => slotRenderer(name, owner as MessageImagesOwnerProps))
      const view = render(<LocalizedTrajectoryTable turns={turns} {...FOLD_PROPS} t={translate}
        renderSlot={renderSlot} loadImage={loadImage} />)
      fireEvent.click(view.container.querySelector('[data-trajectory-row-key]')!)
      for (const tab of [summaryTab, previewTab]) {
        fireEvent.click(screen.getByRole('tab', { name: tab }))
        const list = screen.getByRole('list', { name: listLabel })
        const names = [...list.querySelectorAll('[title]')].map(el => el.getAttribute('title'))
        expect(names).toEqual([imageLabel, file.name, imageLabel.replace('1', '2')])
        expect(within(list).getByText('TXT · 0B')).toBeTruthy()
        expect(within(list).getAllByText('image/png · 68B · 40 × 800')).toHaveLength(2)
        expect(renderSlot).toHaveBeenCalledWith('conversation.trajectory.images', {
          images: [{ attachment, label: imageLabel }], align: 'start', thumbnail: true, loadImage,
        })
      }
      fireEvent.click(screen.getByRole('tab', { name: rawTab }))
      expect(screen.queryByTestId('record-images')).toBeNull()
      const disclosures = [...view.container.querySelectorAll('details')]
      expect(disclosures).toHaveLength(3)
      expect(disclosures.every(el => !el.open)).toBe(true)
      expect(disclosures.map((el): unknown => JSON.parse(el.querySelector('pre')!.textContent)))
        .toEqual([content[1], content[3], content[4]])
      const blocks = [...disclosures[0]!.parentElement!.children]
      expect(blocks.map(el => el.tagName)).toEqual(['SECTION', 'DETAILS', 'SECTION', 'DETAILS', 'DETAILS'])
      expect(blocks[0]!.querySelector('pre')!.textContent).toBe('**before**')
      expect(blocks[2]!.querySelector('pre')!.textContent).toBe('after')
    },
  )

  it('renders a tool-result image through the shared gallery in the Result tab', async () => {
    const { render, renderSlot } = await imageSlotFixture()
    const attachment = {
      attachmentId: brandString<AttachmentId>(`sha256:${'b'.repeat(64)}`),
      mediaType: 'image/png',
      bytes: 68,
      width: 320,
      height: 640,
      name: 'capture.png',
    } satisfies NonNullable<
      NonNullable<TrajectoryTurnModel['groups'][number]['cells'][number]['outputBlocks']>[number]['attachment']
    >
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{
        title: 'Step 1',
        cells: [{
          index: 1,
          kind: 'tool',
          text: 'read_image {"path":"a.png"}',
          outputDetail: 'Images ×1',
          outputBlocks: [{ type: 'image', content: '', attachment }],
          timeSeconds: 0.1,
        }],
      }],
    }]

    render(<TrajectoryTable turns={turns} {...FOLD_PROPS} renderSlot={renderSlot} />)
    fireEvent.click(screen.getByRole('row', { name: /TOOL/ }))
    fireEvent.click(screen.getByRole('tab', { name: 'Result' }))

    const gallery = screen.getAllByTestId('record-images').at(-1)
    expect(gallery?.getAttribute('data-count')).toBe('1')
    expect(gallery?.querySelector('[data-attachment-id]')?.getAttribute('data-attachment-id'))
      .toBe(String(attachment.attachmentId))
  })

  it('keeps the failure name beside an image-only error result', async () => {
    const { render, renderSlot } = await imageSlotFixture()
    const attachment = {
      attachmentId: brandString<AttachmentId>(`sha256:${'c'.repeat(64)}`),
      mediaType: 'image/png',
      bytes: 68,
      width: 320,
      height: 320,
      name: 'failed.png',
    } satisfies NonNullable<
      NonNullable<TrajectoryTurnModel['groups'][number]['cells'][number]['outputBlocks']>[number]['attachment']
    >
    const turns: readonly TrajectoryTurnModel[] = [{
      turn: 1,
      groups: [{
        title: 'Step 1',
        cells: [{
          index: 1,
          kind: 'tool',
          text: 'render {"target":"chart"}',
          outputDetail: 'ToolError: RENDER_TRUNCATED',
          outputBlocks: [{ type: 'image', content: '', attachment }],
          isError: true,
          timeSeconds: 0.1,
        }],
      }],
    }]

    render(<TrajectoryTable turns={turns} {...FOLD_PROPS} renderSlot={renderSlot} />)
    fireEvent.click(screen.getByRole('row', { name: /TOOL/ }))
    fireEvent.click(screen.getByRole('tab', { name: 'Result' }))

    expect(screen.getByText('ToolError: RENDER_TRUNCATED')).toBeTruthy()
    const gallery = screen.getAllByTestId('record-images').at(-1)
    expect(gallery?.getAttribute('data-count')).toBe('1')
  })

  it('keeps the first row and a compact summary when a turn is collapsed', () => {
    render(
      <TrajectoryTable
        turns={TURNS}
        {...FOLD_PROPS}
        collapsedTurns={new Set([1])}
      />,
    )
    expect(screen.queryByRole('columnheader')).toBeNull()
    expect(screen.getByRole('row', { name: /ASSISTANT/ })).toBeTruthy()
    expect(screen.getByRole('row', { name: /Collapsed turn summary/ })).toBeTruthy()
  })

  const CALL_TURNS: readonly TrajectoryTurnModel[] = [{
    turn: 1,
    groups: [{
      title: 'Step 1',
      cells: [{
        index: 1,
        kind: 'tool',
        text: 'bash · {"command":"pwd"}',
        inputDetail: '{"command":"pwd"}',
        callId: 'call-1',
        timeSeconds: 0.1,
      }],
    }],
  }]

  const NESTED_CALL_TURNS: readonly TrajectoryTurnModel[] = [{
    turn: 1,
    groups: [{
      title: 'Step 1',
      cells: [
        {
          index: 1,
          kind: 'message',
          text: 'Plan',
          outputDetail: 'Plan',
          timeSeconds: 1,
        },
        {
          index: 2,
          kind: 'tool',
          text: 'run_code · {"code":"..."}',
          inputDetail: '{"code":"..."}',
          callId: 'root',
          timeSeconds: 0.5,
        },
        {
          index: 3,
          kind: 'subtool',
          text: 'bash · {"command":"ls"}',
          callId: 'nested-first',
          timeSeconds: 0.1,
        },
        {
          index: 4,
          kind: 'subtool',
          text: 'read · {"file":"a"}',
          callId: 'nested-target',
          timeSeconds: 0.1,
        },
        {
          index: 5,
          kind: 'tool',
          text: 'write · {"file":"b"}',
          callId: 'sibling',
          timeSeconds: 0.2,
        },
      ],
    }],
  }]

  const NESTED_CALLS = NESTED_CALL_TURNS[0]!.groups[0]!.cells
  const NESTED_ASSISTANT_ID = trajectoryRecordId(NESTED_CALLS[0]!)
  const NESTED_TOOL_ID = trajectoryRecordId(NESTED_CALLS[1]!)

  function toggled<T>(current: ReadonlySet<T>, id: T): Set<T> {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  }

  function NestedCallTable({
    initialAssistants = [],
    initialTools = [],
    initialTurns = [],
    inspectCallId,
    onInspectApplied,
  }: {
    initialAssistants?: readonly string[]
    initialTools?: readonly string[]
    initialTurns?: readonly number[]
    inspectCallId?: string
    onInspectApplied?: () => void
  }) {
    const [collapsedAssistants, setCollapsedAssistants] = useState(() => new Set(initialAssistants))
    const [collapsedTools, setCollapsedTools] = useState(() => new Set(initialTools))
    const [collapsedTurns, setCollapsedTurns] = useState(() => new Set(initialTurns))
    return (
      <TrajectoryTable
        turns={NESTED_CALL_TURNS}
        collapsedAssistants={collapsedAssistants}
        onToggleAssistant={(id) => { setCollapsedAssistants(current => toggled(current, id)) }}
        collapsedTools={collapsedTools}
        onToggleTool={(id) => { setCollapsedTools(current => toggled(current, id)) }}
        collapsedTurns={collapsedTurns}
        onToggleTurn={(turn) => { setCollapsedTurns(current => toggled(current, turn)) }}
        {...(inspectCallId === undefined ? {} : { inspectCallId })}
        {...(onInspectApplied === undefined ? {} : { onInspectApplied })}
      />
    )
  }

  it('folds only a tool\'s subcalls and keeps its sibling tool visible', () => {
    render(<NestedCallTable initialTools={[NESTED_TOOL_ID]} />)

    const summary = screen.getByRole('row', {
      name: /Collapsed subcalls summary, 2 tool calls · bash, read/,
    })
    expect(summary.getAttribute('data-collapsed-summary')).toBe('tool')
    expect(summary.textContent).toBe('…2 tool calls · bash, read')
    expect(summary.tabIndex).toBe(0)
    expect(screen.getByRole('row', { name: /TOOL.*run_code/ })).toBeTruthy()
    expect(screen.getByRole('row', { name: /TOOL.*write/ })).toBeTruthy()
    expect(screen.queryByRole('row', { name: /SUBTOOL/ })).toBeNull()
  })

  it.each(['click', 'Enter', ' '])('expands a folded subcall summary with %j', (activation) => {
    render(<NestedCallTable initialTools={[NESTED_TOOL_ID]} />)
    const summary = screen.getByRole('row', { name: /Collapsed subcalls summary/ })

    if (activation === 'click') fireEvent.click(summary)
    else fireEvent.keyDown(summary, { key: activation })

    expect(screen.getAllByRole('row', { name: /SUBTOOL/ })).toHaveLength(2)
    expect(screen.queryByRole('row', { name: /Collapsed subcalls summary/ })).toBeNull()
  })

  it('preserves nested fold state while outer summaries expand', () => {
    render(
      <NestedCallTable
        initialAssistants={[NESTED_ASSISTANT_ID]}
        initialTools={[NESTED_TOOL_ID]}
        initialTurns={[1]}
      />,
    )

    expect(screen.getByRole('row', { name: /Collapsed turn summary/ })).toBeTruthy()
    expect(screen.queryByRole('row', { name: /Collapsed assistant summary/ })).toBeNull()
    expect(screen.queryByRole('row', { name: /Collapsed subcalls summary/ })).toBeNull()

    fireEvent.click(screen.getByRole('row', { name: /Collapsed turn summary/ }))
    expect(screen.getByRole('row', { name: /Collapsed assistant summary, 4 tool calls/ }))
      .toBeTruthy()
    expect(screen.queryByRole('row', { name: /Collapsed subcalls summary/ })).toBeNull()

    fireEvent.click(screen.getByRole('row', { name: /Collapsed assistant summary/ }))
    expect(screen.getByRole('row', { name: /Collapsed subcalls summary, 2 tool calls/ }))
      .toBeTruthy()
    expect(screen.getByRole('row', { name: /TOOL.*write/ })).toBeTruthy()
    expect(screen.queryByRole('row', { name: /SUBTOOL/ })).toBeNull()

    fireEvent.click(screen.getByRole('row', { name: /Collapsed subcalls summary/ }))
    expect(screen.getAllByRole('row', { name: /SUBTOOL/ })).toHaveLength(2)
    expect(screen.queryByRole('row', { name: /Collapsed/ })).toBeNull()
  })

  it('expands every collapsed parent when inspecting a nested subcall', () => {
    const onInspectApplied = vi.fn()
    render(
      <NestedCallTable
        initialAssistants={[NESTED_ASSISTANT_ID]}
        initialTools={[NESTED_TOOL_ID]}
        inspectCallId="nested-target"
        onInspectApplied={onInspectApplied}
      />,
    )

    expect(onInspectApplied).toHaveBeenCalledOnce()
    expect(screen.getByRole('row', { name: /SUBTOOL.*read/ }).getAttribute('aria-selected'))
      .toBe('true')
    expect(screen.queryByRole('row', { name: /Collapsed/ })).toBeNull()
  })

  it('an inspect target opens the matching record and acknowledges once', () => {
    const onInspectApplied = vi.fn()
    render(
      <TrajectoryTable
        turns={CALL_TURNS}
        {...FOLD_PROPS}
        inspectCallId="call-1"
        onInspectApplied={onInspectApplied}
      />,
    )

    expect(screen.getByRole('row', { name: /TOOL/ }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('complementary', { name: 'Event details' })).toBeTruthy()
    expect(onInspectApplied).toHaveBeenCalledOnce()
  })

  it('an unmatched inspect target stays pending without acknowledgement', () => {
    const onInspectApplied = vi.fn()
    render(
      <TrajectoryTable
        turns={CALL_TURNS}
        {...FOLD_PROPS}
        inspectCallId="call-missing"
        onInspectApplied={onInspectApplied}
      />,
    )

    expect(screen.getByRole('row', { name: /TOOL/ }).getAttribute('aria-selected')).toBe('false')
    expect(onInspectApplied).not.toHaveBeenCalled()
  })
})

it('preserves seconds and token units in translated metric labels', () => {
  expect(makeTranslate(es)('unit.seconds', { value: '1.25' })).toBe('1.25 s')
  expect(makeTranslate(pt)('unit.tokens', { value: 42 })).toBe('42 tok')
})
