/** Platform setup guidance prefixed to the shared application and window instructions. */
import { COMMON_GUIDANCE, PLATFORM_INPUT_NOTES } from '@deepseek-ai/dsh-cua/guidance'
import { InputGapConfig } from './input-gap.ts'
import type { Config } from './index.ts'

/** Windows operation levels, application selectors, and input availability. */
export const PLATFORM_GUIDANCE = 'Windows: accessibility tree operations are available only at window level. Simulated mouse and keyboard input are available at window level. Supported modifiers: ctrl, alt, shift, win. control is an alias for ctrl.'

const methodDetails = new Map<string, string>([
  ['mouseMove', 'On Windows, moveBy takes physical pixels. Each move starts from the center of the client area and is clamped to its edges. Windows message coordinates use the receiving window’s DPI.'],
  ['cua.listApps', 'Windows aggregates applications from eligible visible top-level windows in the current Windows session.'],
  ['cua.getApp', 'Pass an exact id from listApps or findApps, or an existing absolute .exe path. After consent, applications with isRunning: false are launched. Application windows may take a few seconds to appear after launch and may belong to a different application ID. Refresh getWindows after a short wait; use listApps or findApps to locate and select the owning application when needed, then choose its window.'],
  ['cua.findApps', 'Windows searches installed applications listed in StartApps. This list may be incomplete; if an application is not found, ask the user for its location. An absolute .exe path can also be queried directly.'],
  ['app.launch', 'A single-instance application may only activate its existing instance. The launched instance may be associated with a different application ID.'],
  ['getAccessibilityTree', 'Set the node count or depth for one read. Windows accepts maxElements from 1 to 10000 and maxDepth from 1 to 100. Omitted limits use the provider settings; maxDepth=1 includes only the window root. If the tree is truncated, select a narrower window or increase the relevant limit. includeMenus expands menu contents. Element IDs are UI Automation RuntimeIds formatted as slash-separated integer strings, such as "12/345/6". Pass the complete string unchanged as elementId. Each element lists all its supported patterns, not action names. Disabled is an observed state, not a prohibition on attempting an operation.'],
  ['listActions', 'Actions use case-sensitive Pattern.Action names, such as "Invoke.Invoke", "Toggle.Toggle", and "ExpandCollapse.Expand". Each pattern has a known set of native UI Automation operations. One pattern can expose multiple actions. Use a known operation of an advertised pattern directly; call listActions when you need to confirm the exposed operations. Query methods are not exposed through performAction.'],
  ['invoke', 'The provider chooses default action for well-known patterns. A failed operation is not retried through another pattern or simulated input.'],
  ['typeText', 'Type literal text at the app\'s current focus. Sends text one UTF-16 code unit at a time; surrogate pairs and multi-code-point characters or sequences may not be supported, and target programs may not respond to line breaks or other control characters.'],
  ['paste', 'Write text or HTML to the system clipboard, overwriting the existing contents without restoring them, and send Ctrl+V to the target window as the paste convention.'],
  ['performAction', 'Use the exact Pattern.Action name. Omit argument or pass null for a parameter-free operation. Pass a single parameter as its direct JSON value; pass multiple parameters as an object using their native names. Enum values use their exact names as strings. Examples: await win.performAction(id, "Value.SetValue", "hello"); await win.performAction(id, "Window.SetWindowVisualState", "Normal"); await win.performAction(id, "Transform.Resize", { width: 800, height: 600 }).'],
])

const backgroundInputNotes = `Windows posts background keyboard and mouse input via PostMessage. Known limits:
- Simulated keyboard does not support UWP applications because AttachThreadInput is unavailable.
- Modifier and multi-key combinations can be unreliable because of PostMessage limits.
- Simulated mouse does not support UI frameworks with EnableMouseInPointer enabled, including UWP, WPF, and WinUI; Chromium-based applications are known to work.`
const systemInputNotes = `With useSystemInput: true, moveBy passes [dx, dy] directly to SendInput. Mouse speed and acceleration settings may affect the actual distance. The selected window must be in front. The pointer may be outside it, including during mouse capture. Nonzero input reports systemPointerMoved even if the cursor is locked. Known limits:
- Input may not be received when the user changes focus mid-operation.
- Raw-input enabled games do not process SendInput.`

const catalog = (systemInput: boolean) => `${PLATFORM_GUIDANCE}

${COMMON_GUIDANCE.replace(/^CuaAppInfo = .*$/m,
  '$& Windows application IDs are opaque selectors. Copy the returned id unchanged; do not construct an ID from an application name or executable. An executable hosting multiple applications requires a specific returned id. Windows records have identity: null.')
  .replace(/^- ([\w.]+)\(.*$/gm, (entry, method: string) => {
    const detail = methodDetails.get(method)
    if (!detail) return entry
    if (method === 'mouseMove' && systemInput) return `${entry} [Window messages only] ${detail}`
    if (method === 'getAccessibilityTree' || method === 'typeText' || method === 'paste') return `${entry.replace(/ — .*$/, '')} — ${detail}`
    return `${entry} ${detail}`
  })}`

/**
 * Describes the Windows input routes available to the model.
 * @param systemInput Whether the profile allows explicit system input.
 * @param inputGap Per-action quiet interval, wait budget and input events for this connection.
 * @param activityEnabled Whether this connection reports activity on observed windows.
 * @returns Windows operation instructions for the available input routes.
 */
export function windowsGuidance(systemInput: boolean, inputGap: Config['inputGap'] = InputGapConfig({}), activityEnabled = true): string {
  const notes = systemInput ? `${backgroundInputNotes}\n${systemInputNotes}` : backgroundInputNotes
  function requirement(action: string, gap: Config['inputGap']['activate']): string {
    const input = gap.events === 'keyboard' ? 'keyboard' : 'desktop'
    return `- ${action} requires ${gap.quietForMs} ms without ${input} input and waits up to ${gap.maxWaitMs} ms.`
  }
  const waiting = [
    'Before dispatch, Windows checks for a quiet interval. If input is recent, it checks again at the interval shown below and once at the deadline.',
    '',
  ]
  if (inputGap.show === 'off') waiting.push('- `show()` does not wait for an input gap.')
  else waiting.push(requirement('`show()`', inputGap.show))
  waiting.push(requirement('`activate()`', inputGap.activate),
    requirement('A Windows `typeText()`, `paste()` or `scroll()` call', inputGap.useSystemInput))
  if (systemInput) waiting.push(`${requirement('An action using `useSystemInput: true`', inputGap.useSystemInput)} Explicit releases skip this check.`)
  waiting.push('', 'Application launch uses the activate() policy because Windows may bring the application to the foreground.',
    'USER_ACTIVE means the helper exhausted the wait budget and the action was not dispatched. Continue with background work if possible, or wait for the user before retrying.')
  const paragraphs = [catalog(systemInput).replace(PLATFORM_INPUT_NOTES, `${notes}\n\n`), waiting.join('\n')]
  if (activityEnabled) paragraphs.push('After you read or act on a window, a notice identifies the first subsequent interaction by another agent or external input during its watch interval. Check the window before using an earlier observation.')
  return paragraphs.join('\n\n')
}

/** Windows instructions with system input requests blocked. */
export const GUIDANCE = windowsGuidance(false)
