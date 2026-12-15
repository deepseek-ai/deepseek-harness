/** Platform setup guidance prefixed to the shared application and window instructions. */
import { COMMON_GUIDANCE, PLATFORM_INPUT_NOTES } from '@deepseek-ai/dsh-cua/guidance'
import { InputGapConfig } from './input-gap.ts'
import type { Config } from './index.ts'

/** macOS operation levels, permissions, selectors, and native measurement units. */
export const PLATFORM_GUIDANCE = 'macOS: accessibility tree operations are available at app or window level. Simulated keyboard input is available at app level. Simulated mouse input is available at window level. pressKey, click, and drag accept command, control (or ctrl), option (or alt), shift, and fn. pressKey also accepts cmd for command. For pointer input on a sheet, select its window ID with app.getWindow(id). For menu items outside a window, use app.invoke(id). findApps searches /Applications, /System/Applications, and ~/Applications. Use the Computer Use permission page to grant the helper application Accessibility and Screen Recording permissions in System Settings. Native window and AX bounds use macOS points, while delivered screenshots carry their own pixel dimensions. show() restores a window on its own Space without taking focus; app.activate() may switch Spaces. Stage Manager can present reduced window geometry; explain any required foreground step before calling app.activate() or performing an advertised AXRaise action.'

function operationGuidance(treeAdvice: string, systemInput: boolean): string {
  const mouseGuidance = 'Prefer selectText for a supported text range and ordinary window-directed drag for a draggable control. If the effect is unclear, inspect the window before choosing another action.'
  const catalog = COMMON_GUIDANCE.replace(/^CuaAppInfo = .*$/m,
    '$& On macOS, identity comes from the canonical application bundle path. For installations sharing an id, pass their non-null identity unchanged to cua.getApp. To select a specific running instance, pass String(pid); instances of the same installation can share both id and identity. Running records include a pid; stopped records omit it.')
    .replace('## Simulated mouse\n', `## Simulated mouse\n${systemInput ? 'Leave useSystemInput unset for ordinary operations, even after approval. ' : ''}${mouseGuidance}\n\n`)
    .replace(PLATFORM_INPUT_NOTES, '')
  const methodDetails = new Map<string, string>([
    ['app.activate', 'dispatched is false when the app was already in front.'],
    ['app.show', 'If a window is already visible, no action is taken. Otherwise restore a window or ask the app to reopen one; the resulting window ID may be new.'],
    ['window.show', 'If the selected window was closed, call app.show() and use the returned windowId. Use app.activate() to keep the app in front.'],
    ['cua.listApps', 'Each row represents one running process.'],
    ['cua.findApps', 'Each row represents an installation.'],
    ['sendKeyEvent', "For example W down, D down, D up, W up. A repeated 'down' for an ordinary held key sends one repeat without adding another hold."],
    ['getAccessibilityTree', `Pass showDiff: true for a numbered tree, then apply edits in order: ~ updates a row, + inserts one, > moves its subtree. The position suffix ^P means first child of P (^root for the first root); >S means after sibling S. Unanchored + rows continue an insertion by indentation (first child or next sibling). Remove the listed IDs last. Use current actionable IDs for input. Omit showDiff or pass false for a full tree. macOS accepts maxElements up to 100000 and maxDepth up to 512. If the tree is truncated, select a narrower window or raise the reported limit on the next read. ${treeAdvice} Use element ids from the file only while that observation is current.`],
    ['mouseMove', 'By default macOS uses accessibility hover and returns HOVER_UNAVAILABLE without moving the pointer if hover is not supported at the target.'],
    ['toggleMouse', 'Press over the selected foreground window. By default the window receives the events, even a release outside it, and the system button stays up.'],
    ['click', 'By default, win.click(target) sends mouse events to the selected window without moving the system pointer. The window can be in the background. Some apps ignore background clicks. win.click(id) targets the center of the element’s full bounds. If that point falls outside the window, use win.click([x, y]) on a visible part of the control.'],
  ])
  const systemDetails = systemInput ? new Map([
    ['sendKeyEvent', 'System down requires the selected foreground app; use the same useSystemInput value for explicit key up.'],
    ['mouseMove', 'Physical movement requires an unobscured foreground target. Explain any necessary activation and observe the target again. For signed motion, call win.mouseMove([dx, dy], { moveBy: true, useSystemInput: true }) with the pointer over the foreground window. Use signed 32-bit integers, positive right and down. This sends movement at the current pointer without repositioning it or requiring a screenshot. Omit normalized. A held system button turns the motion into a drag.'],
    ['toggleMouse', 'Pass useSystemInput: true on each down to hold multiple system buttons in the same window. Up uses the route and window saved for that button. Physical moves can then drag, including your own mouse movements.'],
    ['pressKey', 'System input requires the selected foreground application and sends modifiers and the main key through the system keyboard queue, then releases them in reverse order.'],
    ['drag', 'Omitting useSystemInput or passing false directs the drag to the window without asking for mouse control. System input requires an unobscured foreground target, presses the requested keyboard modifiers, and releases the mouse button before those modifiers, including on cancellation.'],
    ['click', 'With useSystemInput: true, the app must be in front and the click point unobscured. The system pointer moves to that point. Requested modifier keys are held for the click and released even on cancellation.'],
  ]) : undefined
  return `${PLATFORM_GUIDANCE}

${catalog.replace(/^- ([\w.]+)\(.*$/gm, (entry, method: string) => {
  const detail = methodDetails.get(method)
  const signature = method === 'mouseMove' && systemInput
    ? entry.replace('normalized?: boolean', 'normalized?: boolean, moveBy?: boolean') : entry
  return [signature, detail, systemDetails?.get(method)].filter(Boolean).join(' ')
})}`
}

const treeAdvice = {
  raw: 'In persistent PTC, capture a large tree with const tree = await win.getAccessibilityTree(). Filter its lines in memory, or save it with await tools.write({ file_path: path, content: tree }) to a new workspace file. Search its contents with tools.grep({ path, pattern }) and use tools.read around a matching line. Use inspect to display the matches you need.',
  standalone: 'Capture a large tree with const tree = await win.getAccessibilityTree(). Filter its lines in memory and use inspect to display the matches you need. If needed, save it to a new workspace file with node:fs/promises and use the session’s file tools to search it.',
}
const activityGuidance = 'After you read or act on a window, a notice identifies the first subsequent interaction by another agent or external input during its watch interval. Check the window before using an earlier observation.'

/**
 * Select operation guidance for the current macOS configuration.
 * @param kind - Program environment receiving the instructions.
 * @param activityEnabled - Whether this connection reports recent activity.
 * @param systemInput - Whether the profile exposes explicit system input.
 * @param inputGap - Per-action input scope, required quiet time and wait budget for this connection.
 * @returns Model-facing instructions for the configured operations.
 */
export function macosGuidance(kind: 'raw' | 'standalone', activityEnabled: boolean, systemInput = false,
  inputGap: Config['inputGap'] = InputGapConfig({})): string {
  function requirement(action: string, gap: Config['inputGap']['show']): string {
    const input = gap.events === 'keyboard' ? 'keyboard' : 'desktop'
    return `- ${action} requires ${gap.quietForMs} ms without ${input} input and waits up to ${gap.maxWaitMs} ms.`
  }
  const waiting = [
    'Before dispatch, macOS checks for a quiet interval. If input is recent, it checks again at the interval shown below and once at the deadline.',
    '',
    requirement('`show()`', inputGap.show),
    requirement('`activate()`', inputGap.activate),
  ]
  if (systemInput) waiting.push(`${requirement('An action using `useSystemInput: true`', inputGap.useSystemInput)} Explicit releases skip this check.`)
  waiting.push('', 'USER_ACTIVE means the helper exhausted the wait budget and the action was not dispatched. Continue with background work if possible, or wait for the user before retrying.')
  const paragraphs = [operationGuidance(treeAdvice[kind], systemInput), waiting.join('\n')]
  if (activityEnabled) paragraphs.push(activityGuidance)
  return paragraphs.join('\n\n')
}

/** Native PTC operation instructions with system input requests blocked. */
export const GUIDANCE = macosGuidance('raw', true)

/** Standalone program instructions with system input requests blocked. */
export const PROGRAM_GUIDANCE = macosGuidance('standalone', true)
