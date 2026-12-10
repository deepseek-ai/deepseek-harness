/** Platform setup guidance prefixed to the shared application and window instructions. */
import { COMMON_GUIDANCE, PLATFORM_INPUT_NOTES } from '@deepseek-ai/dsh-cua/guidance'

/** Windows operation levels, application selectors, and input availability. */
export const PLATFORM_GUIDANCE = 'Windows: accessibility tree operations are available only at window level. Simulated mouse and keyboard input are available at window level. Supported modifiers: ctrl, alt, shift, win. control is an alias for ctrl.'

const methodDetails = new Map<string, string>([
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
const systemInputNotes = `With useSystemInput: true, Windows posts system input via SendInput. Known limits:
- Input may not be received when the user changes focus mid-operation.
- Raw-input enabled games do not process SendInput.`

const catalog = `${PLATFORM_GUIDANCE}

${COMMON_GUIDANCE.replace(/^CuaAppInfo = .*$/m,
  '$& Windows application IDs are opaque selectors. Copy the returned id unchanged; do not construct an ID from an application name or executable. An executable hosting multiple applications requires a specific returned id. Windows records have identity: null.')
  .replace(/^- ([\w.]+)\(.*$/gm, (entry, method: string) => {
    const detail = methodDetails.get(method)
    if (!detail) return entry
    if (method === 'getAccessibilityTree' || method === 'typeText' || method === 'paste') return `${entry.replace(/ — .*$/, '')} — ${detail}`
    return `${entry} ${detail}`
  })}`

/**
 * Describes the Windows input routes available to the model.
 * @param systemInput Whether the profile allows explicit system input.
 * @returns Windows operation instructions for the available input routes.
 */
export function windowsGuidance(systemInput: boolean): string {
  const notes = systemInput ? `${backgroundInputNotes}\n${systemInputNotes}` : backgroundInputNotes
  return catalog.replace(PLATFORM_INPUT_NOTES, `${notes}\n\n`)
}

/** Windows instructions for the default profile. */
export const GUIDANCE = windowsGuidance(false)
