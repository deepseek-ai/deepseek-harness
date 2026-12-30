/** What each everyday operation is meant to change. Everything else that it restyles or evaluates is work to optimize. */
import { AREA_ROOTS, type MeantElements } from './page-areas.ts'

/** The stylesheets of the panel that opens or closes, and of the slot it docks in. */
const SESSION_PANEL = [
  'ui-session-panel/src/client/SessionPanel.module.css',
  'ui-chat/src/client/chat/ChatView.module.css',
]
/** Message actions also appear in the sibling-search regression check. */
export const MESSAGE_ACTIONS = 'ui-chat/src/client/chat/MessageIconActions.module.css'
/** The stylesheets of a Turn that an operation inserts. */
const INSERTED_TURN = [
  'ui-primitives/src/client/markdown/MarkdownText.module.css',
  MESSAGE_ACTIONS,
  'ui-chat/src/client/chat/TurnTailNodeView.module.css',
]
/** The stylesheet that styles a Tool row under the pointer, and new ones. */
const TOOL_ROW = 'ui-tool/src/client/tool/components/ToolRow.module.css'
/** The stylesheet that hides an empty accessory seat on newly inserted Tool rows. */
const DISCLOSURE_ACCESSORY = 'ui-primitives/src/client/DisclosureAccessory.module.css'

/** Controls at the edges of the conversation column, which follow its width and the height of the composer. The slot
 * around the Back to bottom button renders only while the tail is out of view and has no attribute of its own. */
const MOVING_CONTROLS = [
  '[data-conversation-content] nav',
  '[data-chat-aside]',
  '[data-width-handle]',
  '[class*="_toBottomSlot"]',
].join(', ')
/** Parts of the composer and the header that a container query compacts below a width: the two control rows, and the
 * seat and mode labels whose text the queries hide. No attribute names them, and an icon span shares each trigger. */
const COMPACTED_PARTS = [
  '[data-composer-seat] :is([class*="_tools"], [class*="_modes"], [class*="_trailing"], [class*="_seatLabel"], [class*="_triggerLabel"])',
  // The header actions wrapper has no attribute of its own; the slot it holds does.
  '[data-slot="conversation.header"] :has(> [data-slot="conversation.session.header.actions"])',
].join(', ')
/** The line block of a fitted user bubble, whose translation follows the widest line at the current width. A fit
 * restyles only this block; no attribute names it. */
const FITTED_LINES = '[class*="_fitted"] > [class*="_lines"]'
const FOLLOWING_WIDTH = `${MOVING_CONTROLS}, ${COMPACTED_PARTS}, ${FITTED_LINES}`
/** The column switches between full navigation and a rail or title bar controls.
 * Its own rows and workspace list change, but existing messages do not. */
const LEFT_SIDEBAR = {
  within: AREA_ROOTS['left Sidebar'],
  only: `${FOLLOWING_WIDTH}, [data-side="sidebar"], :has(> [data-rightbar-col])`,
  stylesheets: ['ui-sidebar/src/client/SidebarRoot.module.css', 'ui-workspace/src/client/rows/WorkspaceBrowser.module.css'],
}

/** The elements and `:has()` stylesheets that an operation is meant to change or evaluate. The controls that it presses are always included. */
export interface MeantWork extends MeantElements {
  /** Invalidation reasons that Chromium gives for elements whose own style depends on what changed. */
  reasons?: readonly string[]
  /** A `:has()` rule that Chromium evaluates outside these stylesheets is work to optimize. */
  stylesheets?: readonly string[]
}

/** The measured operations, in an order that returns the page to its starting state, apart from the streamed Turn. */
export const MEANT_WORK = {
  // The Turn beside the inserted page draws the seam to it.
  'load the last older page': { turn: 'first', within: '[data-chat-history]', stylesheets: [...INSERTED_TURN, TOOL_ROW, DISCLOSURE_ACCESSORY] },
  'type': {},
  // The send button turns on and off with the draft. `data-sending` marks it only while a reply runs, and its label
  // changes with the state, so its class names it.
  'grow and clear the draft': { within: '[data-composer-seat] [class*="_primary"]', only: MOVING_CONTROLS },
  // The navigator marks the Turn in view.
  'scroll': { within: '[data-conversation-content] nav' },
  'expand a Turn': { turn: 'pressed' },
  'expand a Tool group': { turn: 'pressed', stylesheets: [TOOL_ROW] },
  'expand a Tool card': { turn: 'pressed', stylesheets: [TOOL_ROW] },
  'collapse a Tool card': { turn: 'pressed', stylesheets: [TOOL_ROW] },
  'collapse a Turn': { turn: 'pressed' },
  // The conversation makes room for the docked panel.
  'open the Session panel': { only: `[data-conversation-scroll], ${MOVING_CONTROLS}`, stylesheets: SESSION_PANEL },
  'close the Session panel': { within: '[data-session-panel]', only: `[data-conversation-scroll], ${MOVING_CONTROLS}`, stylesheets: SESSION_PANEL },
  'hover the Session list': {},
  'open the account menu': { stylesheets: ['ui-primitives/src/client/Menu.module.css'] },
  // Opening it closes the menu and releases its trigger.
  'open Settings': { within: '[role="menu"], [aria-label="Account menu"]', stylesheets: ['ui-settings-general/src/client/GeneralSection.module.css'] },
  // Escape closes the dialog and returns focus to its trigger.
  'press the first key after the mouse, closing Settings': { within: '[role="dialog"]', only: '[aria-label="Account menu"]' },
  'open the right Sidebar': { within: '[data-rightbar-col]', only: `${FOLLOWING_WIDTH}, [data-slot="root"] > *, [data-side="rightbar"]` },
  'drag the right Sidebar': { within: '[data-rightbar-col]', only: `${FOLLOWING_WIDTH}, [data-slot="root"] > *` },
  'close the right Sidebar': { within: '[data-rightbar-col], [data-conversation-content] nav', only: `${FOLLOWING_WIDTH}, [data-slot="root"] > *, [data-side="rightbar"]` },
  // Table cells are at most 30vw wide.
  'resize the window': { reasons: ['ViewportUnits'], only: FOLLOWING_WIDTH },
  // The last Turn gives up its actions, and the navigator gains a mark.
  'send a message and stream the reply': { turn: 'last', within: '[data-composer-input], [data-composer-seat] [class*="_primary"], [data-conversation-content] nav', stylesheets: [...INSERTED_TURN, TOOL_ROW] },
  'collapse the left Sidebar': LEFT_SIDEBAR,
  'expand the left Sidebar': LEFT_SIDEBAR,
} as const satisfies Record<string, MeantWork>

/** The name of a measured operation. */
export type OperationName = keyof typeof MEANT_WORK
/** The names of all measured operations, in order. */
export const OPERATIONS = Object.keys(MEANT_WORK) as OperationName[]
