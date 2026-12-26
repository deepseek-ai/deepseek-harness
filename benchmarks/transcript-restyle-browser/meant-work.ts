/** What each everyday operation is meant to change. Everything else that it restyles or evaluates is work to optimize. */
import type { MeantElements } from './page-areas.ts'

const rulesOf = (stylesheet: string, selectors: string[]): string[] => selectors.map(selector => `${stylesheet} ${selector}`)

/** They lay out the sections and rows of the panel that opens or closes. */
const SESSION_PANEL = rulesOf('ui-session-panel/src/client/SessionPanel.module.css', [
  '.actions:has(> [data-slot]:empty)',
  '.head:has(> .titleHeading > .headToggle:focus-visible)',
  '.head:hover:has(> .grip) > .actions',
  '.head:hover:not(:has(> .grip:hover)):not(:has(> .actions :where(button, a, [role="button"]):hover))',
  '.panel :where([data-session-panel-row] > [data-row-part="body"]:has([data-row-part="detail"]) > [data-row-part="icon"])',
  '.panel :where([data-session-panel-row] > [data-row-part="body"]:has([data-row-part="detail"]))',
  '.panel :where([data-session-panel-row] > [data-row-part="menu"]:has([aria-expanded="true"]))',
  '.panel :where([data-session-panel-row] > [data-row-part="menu"]:is(:empty, :has(> [data-slot-factory]:only-child:empty)))',
  '.panel :where([data-session-panel-row]:has(> [data-row-part="menu"] [aria-expanded="true"]))',
  '.panel :where([data-session-panel-row]:has(> button[data-row-part="body"]:active))',
  '.panel :where([data-session-panel-row]:has(> button[data-row-part="body"]:focus-visible))',
  '.panel :where([data-session-panel-row]:hover:is(:has(> button[data-row-part="body"]), :has(> [data-row-part="menu"]:not(:empty)):not(:has(> [data-row-part="menu"] > [data-slot-factory]:only-child:empty))))',
  '.section:has(> .body > [data-slot] > * > [data-slot]:only-child > [data-slot-item]:empty):not(:has(> .body > [data-slot] > * > [data-slot] > :not([data-slot-item]:empty)))',
  '.section:has(> .body > [data-slot] > * > [data-slot]:only-child:empty)',
  '.section:not(:has(> .body > [data-session-panel-activities])):not(:has(> .body > [data-slot] > :not([data-slot-item]:empty)))',
  '.section:nth-child(n+2 of .section:has(> .head > .grip):is(:has(> .body > [data-session-panel-activities]), :has(> .body > [data-slot] > :not([data-slot-item]:empty)):not(:has(> .body > [data-slot] > * > [data-slot]:only-child:empty), :has(> .body > [data-slot] > * > [data-slot]:only-child > [data-slot-item]:empty):not(:has(> .body > [data-slot] > * > [data-slot] > :not([data-slot-item]:empty))))))',
  '.section:nth-child(n+2 of .section:is(:has(> .body > [data-session-panel-activities]), :has(> .body > [data-slot] > :not([data-slot-item]:empty)):not(:has(> .body > [data-slot] > * > [data-slot]:only-child:empty), :has(> .body > [data-slot] > * > [data-slot]:only-child > [data-slot-item]:empty):not(:has(> .body > [data-slot] > * > [data-slot] > :not([data-slot-item]:empty))))))',
  '.section:nth-last-child(n+2 of .section:has(> .head > .grip):is(:has(> .body > [data-session-panel-activities]), :has(> .body > [data-slot] > :not([data-slot-item]:empty)):not(:has(> .body > [data-slot] > * > [data-slot]:only-child:empty), :has(> .body > [data-slot] > * > [data-slot]:only-child > [data-slot-item]:empty):not(:has(> .body > [data-slot] > * > [data-slot] > :not([data-slot-item]:empty))))))',
])
/** It moves the slot that the panel docks in. */
const PANEL_DOCK = rulesOf('ui-chat/src/client/chat/ChatView.module.css', [
  '.asideSlot:has([data-session-panel-moving])',
])
/** They lay out the menu that opens. */
const MENU = rulesOf('ui-primitives/src/client/Menu.module.css', [
  '.list:has(> .search)',
  '.list[data-context-menu]:not([data-menu-popup]):not(:has([role="menuitem"]))',
])
/** They hide empty groups on the Settings page that opens. */
const GENERAL_SETTINGS = rulesOf('ui-settings-general/src/client/GeneralSection.module.css', [
  '.group:has(.card > [data-slot="settings.general.group"] > [data-slot-item] > [data-slot]:only-child:empty)',
  '.group:has(.card > [data-slot="settings.general.group"] > [data-slot-item]:empty)',
])
/** It styles the Tool row under the pointer, and new ones. */
const TOOL_ROW = rulesOf('ui-tool/src/client/tool/components/ToolRow.module.css', [
  '.row:has(.fileTargetLink:hover)',
])
/** They lay out images and code blocks in inserted Markdown. */
const MARKDOWN = rulesOf('ui-primitives/src/client/markdown/MarkdownText.module.css', [
  '.compact .md-code-block > div:has(> [data-code-block-banner])',
  '.markdown :is(blockquote, li) > p:has(> .imageButton ~ .imageButton):not(:has(> :not(.imageButton))):first-child',
  '.markdown :is(blockquote, li) > p:has(> .imageButton ~ .imageButton):not(:has(> :not(.imageButton))):last-child',
  '.markdown li > p:has(> .imageButton ~ .imageButton):not(:has(> :not(.imageButton))):has(+ :is(ul, ol))',
  '.markdown li:not(:where(ul, ol) ol li):has(> p:first-child > .imageButton ~ .imageButton):not(:has(> p:first-child > :not(.imageButton)))',
  '.markdown li:not(:where(ul, ol) ol li):has(> p:last-child > .imageButton ~ .imageButton):not(:has(> p:last-child > :not(.imageButton)))',
  '.markdown p:has(> .imageButton ~ .imageButton):not(:has(> :not(.imageButton)))',
  '.markdown p:has(> .imageButton ~ .imageButton):not(:has(> :not(.imageButton)))::after',
  '.markdown p:has(> .imageButton ~ .imageButton):not(:has(> :not(.imageButton)))::before',
  '.markdown p:has(> .imageButton ~ .imageButton):not(:has(> :not(.imageButton))):first-child',
  '.markdown p:has(> .imageButton ~ .imageButton):not(:has(> :not(.imageButton))):has(+ p > .imageButton ~ .imageButton):not(:has(+ p > :not(.imageButton)))',
  '.markdown p:has(> .imageButton ~ .imageButton):not(:has(> :not(.imageButton))):last-child',
  '.markdown:not(.compact) .tableScroll + p:has(> .imageButton ~ .imageButton):not(:has(> :not(.imageButton)))',
  '.markdown:not(.compact) :is(.fenceSeat, .md-code-block) + p:has(> .imageButton ~ .imageButton):not(:has(> :not(.imageButton)))',
  '.markdown:not(.compact) p:has(> .imageButton ~ .imageButton):not(:has(> :not(.imageButton))):has(+ .tableScroll)',
])
/** It shows the actions of an inserted message. */
const TURN_ACTIONS = rulesOf('ui-chat/src/client/chat/MessageIconActions.module.css', [
  '[data-actions-reveal="hover"] .actions:has([data-action-ongoing])',
])
/** It spaces the cards at the end of an inserted Turn. */
const TURN_TAIL = rulesOf('ui-chat/src/client/chat/TurnTailNodeView.module.css', [
  '.root:has(> [data-slot] > [data-slot-item] [data-turn-card]):not(:has(> [data-slot] > [data-slot-item] > :not([data-turn-card], [data-action-card]), > [data-slot] > [data-slot-item] > [data-action-card] > :not([data-turn-card])))',
])
const INSERTED_TURN = [...MARKDOWN, ...TURN_ACTIONS, ...TURN_TAIL]

/** Controls at the edges of the conversation column, which follow its width and the height of the composer. */
const MOVING_CONTROLS = '[data-conversation-content] nav, [class*="_toBottomSlot"], [class*="_asideSlot"], [class*="_widthHandle"]'
/** Parts of the composer and the header that a container query compacts below a width. */
const COMPACTED_PARTS = '[data-composer-seat] :is([class*="_tools"], [class*="_modes"], [class*="_trailing"], [class*="_seatLabel"], [class*="_triggerLabel"]), [class*="_headerActions"]'
const FOLLOWING_WIDTH = `${MOVING_CONTROLS}, ${COMPACTED_PARTS}`

/** The elements and `:has()` rules that an operation is meant to change or evaluate. The controls that it presses are always included. */
export interface MeantWork extends MeantElements {
  /** Invalidation reasons that Chromium gives for elements whose own style depends on what changed. */
  reasons?: readonly string[]
  /** `every` leaves the rules unchecked. */
  rules?: readonly string[] | 'every'
}

/** The measured operations, in an order that returns the page to its starting state, apart from the streamed Turn. */
export const MEANT_WORK = {
  // The Turn beside the inserted page draws the seam to it.
  'load the last older page': { turn: 'first', within: '[data-chat-history]', rules: [...INSERTED_TURN, ...TOOL_ROW] },
  'type': {},
  // The send button turns on and off with the draft.
  'grow and clear the draft': { within: '[data-composer-seat] [class*="_primary"]', only: MOVING_CONTROLS },
  // The navigator marks the Turn in view.
  'scroll': { within: '[data-conversation-content] nav' },
  'expand a Turn': { turn: 'pressed' },
  'expand a Tool group': { turn: 'pressed', rules: TOOL_ROW },
  'expand a Tool card': { turn: 'pressed', rules: TOOL_ROW },
  'collapse a Tool card': { turn: 'pressed', rules: TOOL_ROW },
  'collapse a Turn': { turn: 'pressed' },
  // The conversation makes room for the docked panel.
  'open the Session panel': { only: `[data-conversation-scroll], ${MOVING_CONTROLS}`, rules: [...SESSION_PANEL, ...PANEL_DOCK] },
  'close the Session panel': { within: '[data-session-panel]', only: `[data-conversation-scroll], ${MOVING_CONTROLS}`, rules: [...SESSION_PANEL, ...PANEL_DOCK] },
  'hover the Session list': {},
  'open the account menu': { rules: MENU },
  // Opening it closes the menu and releases its trigger.
  'open Settings': { within: '[role="menu"], [aria-label="Account menu"]', rules: GENERAL_SETTINGS },
  // While the whole page restyles, every rule is evaluated wherever it applies, so a new one would say nothing about this
  // operation. Check them once the baseline no longer records the page.
  'press the first key after the mouse, closing Settings': { within: '[role="dialog"]', only: '[aria-label="Account menu"]', rules: 'every' },
  'open the right Sidebar': { within: '[data-rightbar-col]', only: `${FOLLOWING_WIDTH}, [data-slot="root"] > *, [data-side="rightbar"]` },
  'drag the right Sidebar': { within: '[data-rightbar-col]', only: `${FOLLOWING_WIDTH}, [data-slot="root"] > *` },
  'close the right Sidebar': { within: '[data-rightbar-col], [data-conversation-content] nav', only: `${FOLLOWING_WIDTH}, [data-slot="root"] > *, [data-side="rightbar"]` },
  // Table cells are at most 30vw wide.
  'resize the window': { reasons: ['ViewportUnits'], only: FOLLOWING_WIDTH },
  // The last Turn gives up its actions, and the navigator gains a mark.
  'send a message and stream the reply': { turn: 'last', within: '[data-composer-seat] form, [data-composer-input], [data-composer-seat] [class*="_primary"], [data-conversation-content] nav', rules: INSERTED_TURN },
} as const satisfies Record<string, MeantWork>

/** The name of a measured operation. */
export type OperationName = keyof typeof MEANT_WORK
/** The names of all measured operations, in order. */
export const OPERATIONS = Object.keys(MEANT_WORK) as OperationName[]
