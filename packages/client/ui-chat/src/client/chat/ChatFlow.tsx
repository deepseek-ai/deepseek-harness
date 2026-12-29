/** Ordered Chat rows, local echoes, and running status share the flow slot's parent. */
import { memo, type ReactElement } from 'react'
import type { PendingSubmission } from '@deepseek-ai/dsh-api-session-controller/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { ChatFlowSlotProps } from '../contract/slots.ts'
import type { ChatSnapshot } from '../contract/snapshot.ts'
import { ChatNodeSeat } from './ChatNodeSeat.tsx'
import { ChatGroupSeat } from './ChatGroupSeat.tsx'
import { PendingSteeringBubble, PendingSubmissionBubble } from './MessageItem.tsx'
import { chatRenderKey } from './render-entry.ts'
import { RunningStatus } from './RunningStatus.tsx'

function openTurnOf(snapshot: ChatSnapshot) {
  const lastTurn = snapshot.timeline.turnOrder.at(-1)
  const turn = lastTurn === undefined ? undefined : snapshot.timeline.turns.get(lastTurn)
  return turn?.status === 'open' ? turn : undefined
}

/**
 * Whether the latest Turn is open and has progressed past its opening step
 * (at least one step has closed, or step 2+ has started). Open step 1 before
 * durable `user/message` is still the Turn's opening input, never mid-turn steering.
 * @param snapshot - current Chat snapshot.
 * @returns true when an open Turn has progressed beyond its opening step.
 */
export function openTurnHasProgressed(snapshot: ChatSnapshot): boolean {
  const turn = openTurnOf(snapshot)
  return turn !== undefined && turn.steps.some(step => step.status === 'closed' || step.step > 1)
}

function openTurnHasContent(snapshot: ChatSnapshot): boolean {
  const turn = openTurnOf(snapshot)
  if (turn === undefined) return false
  if (turn.steps.some(step => step.status === 'closed' || step.step > 1)) return true
  for (let i = snapshot.order.length - 1; i >= 0; i--) {
    const key = snapshot.order[i]
    const node = key === undefined ? undefined : snapshot.nodes.get(key)
    const location = node?.location
    if (location?.kind !== 'turn' && location?.kind !== 'step') continue
    if (location.turn.turn !== turn.turn) break
    if (node?.kind !== 'turn-process') return true
  }
  return false
}

/** A local submission echo, or a Host-projected admitting/steering item without a local submission. */
type PendingInput = ChatFlowSlotProps['pendingInputs'][number]

/** Whether the echo is a local submission rather than a Host-projected Inbox item. */
function isLocalSubmission(item: PendingInput): item is PendingSubmission {
  return 'requestId' in item
}

/** Render the flow without adding a DOM parent or changing keyed row positions. */
export const ChatFlow = memo(function ChatFlow({
  entries, admittingInputs, pendingInputs, lastInputTurn, deferCollapse,
  useSession, useChat, useChatNode, useChatNodeBottom, useChatNodeProcess, useChatGroup, usePresentation, useConnectionState,
  useStore, actions, renderSlot, renderFactorySlot, t, useGroupAction, useGroupHeaderAction,
  cwd, openFile, inspectCall, inspectRequest, forkAt, loadImage,
}: ChatFlowSlotProps) {
  const nodeStore = useChat(snapshot => snapshot.nodes)
  const running = useSession(snapshot => snapshot.running)
  const disconnected = useConnectionState(state => state === 'disconnected' || state === 'connecting')
  const latestTurnAnchor = useChat(snapshot => snapshot.navigation.items().at(-1)?.anchorKey)
  const runningStartTime = useChatNode(latestTurnAnchor ?? '', (node) => {
    const location = node?.location
    return location?.kind === 'turn' || location?.kind === 'step'
      ? location.turn.status === 'open' ? location.turn.start?.time : undefined
      : undefined
  })
  const latestTurnOpen = useChatNode(latestTurnAnchor ?? '', (node) => {
    const location = node?.location
    return (location?.kind === 'turn' || location?.kind === 'step') && location.turn.status === 'open'
  })
  const hasProgressed = useChat(openTurnHasProgressed)
  const latestTurnHasContent = useChat(openTurnHasContent)
  const holding = !running && latestTurnOpen
  const seatProps = {
    nodeStore, useChatNode, useChatNodeBottom, useChatNodeProcess, usePresentation,
    useStore, actions, renderSlot, t, useGroupAction, deferCollapse,
    cwd, openFile, inspectCall, inspectRequest, forkAt, loadImage,
  }
  const rows = entries.map((entry) => {
    switch (entry.kind) {
      case 'node':
        return <ChatNodeSeat {...seatProps} key={chatRenderKey(entry)} nodeKey={entry.key}
          {...entry.groupPart === undefined ? {} : { groupPart: entry.groupPart }} />
      case 'group':
        return <ChatGroupSeat {...seatProps} key={chatRenderKey(entry)} groupKey={entry.key}
          useChatGroup={useChatGroup} useGroupHeaderAction={useGroupHeaderAction}
          renderFactorySlot={renderFactorySlot} />
      default:
        return assertNever(entry)
    }
  })
  const tail = entries.at(-1)
  const node = tail?.kind === 'node' ? nodeStore.get(tail.key) : undefined
  const opensFreshTurn = node?.kind === 'turn-process' && node.location.kind === 'turn'
    && node.location.turn.status === 'open' && node.location.turn.turn !== lastInputTurn
  // Steering claimed mid-turn renders before the running status while keeping the tail slot's 44px top gap.
  // Only a Turn past its opening step can claim mid-turn steering; multi-input opening batches keep 4px spacing.
  // Admitting messages have entered preStep() and precede the running status;
  // pending steering items wait for the next step boundary after it.
  const admitsBatchStart = hasProgressed && node?.kind !== 'steering'
  const admittingRows: ReactElement[] = admittingInputs.map((item, index) => (
    isLocalSubmission(item)
      ? <PendingSubmissionBubble key={item.requestId} submission={item} pending={false}
        batchStart={admitsBatchStart && index === 0}
        loadImage={loadImage} renderFactorySlot={renderFactorySlot} t={t} />
      : <PendingSteeringBubble key={item.id} content={item.content} pending={false}
        batchStart={admitsBatchStart && index === 0}
        loadImage={loadImage} renderFactorySlot={renderFactorySlot} t={t} />
  ))
  const pendingRows: ReactElement[] = pendingInputs.map(item => (
    isLocalSubmission(item)
      ? <PendingSubmissionBubble key={item.requestId} submission={item} pending
        loadImage={loadImage} renderFactorySlot={renderFactorySlot} t={t} />
      : <PendingSteeringBubble key={item.id} content={item.content} pending
        loadImage={loadImage} renderFactorySlot={renderFactorySlot} t={t} />
  ))
  // An empty opening control follows the admitting messages that lead its Turn.
  // All rows share this keyed list so inserting the control keeps them mounted.
  if (opensFreshTurn) {
    rows.splice(rows.length - 1, 0, ...admittingRows.splice(0))
  }
  // Rows enter before the keyed status and pending steering after it, so React never moves its DOM node. The
  // running bit and the Turn's end arrive separately: after the bit clears, an open latest Turn keeps
  // the status slot (hidden) until its actions row takes the slot in the same commit. Conversely, a bare
  // open Turn or an uncollapsed previous Turn awaiting the next input waits for admitting or durable
  // content so RunningStatus never expands the tail before the fold begins.
  const awaitingTurnContent = latestTurnOpen ? !latestTurnHasContent : deferCollapse
  const showStatus = holding || (running && (
    !awaitingTurnContent || admittingInputs.length > 0 || pendingInputs.length > 0
  ))
  return showStatus
    ? [
      ...rows, ...admittingRows,
      <RunningStatus key="running" startTime={runningStartTime} paused={disconnected}
        holding={holding} t={t} />,
      ...pendingRows,
    ]
    : [...rows, ...admittingRows, ...pendingRows]
})
