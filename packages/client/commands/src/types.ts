/** Client-owned commands, Host command decorations and picker options. */
import type { ComponentType } from 'react'
import type { ClientSessionContext } from '@deepseek-ai/dsh-client-input-trigger/client'
import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives/client'

/** Auxiliary action offered beside a {@link SelectConfirmationDetail}. */
export interface SelectConfirmationAction {
  /** Localized button label. */
  readonly label: string
  /** Invoked after the popup dismisses without settling or consuming the draft. */
  readonly onSelect: () => void
}

/** One labeled value shown below a {@link SelectConfirmation} description. */
export interface SelectConfirmationDetail {
  /** Localized label, including any locale-specific separator such as a trailing colon. */
  readonly label: string
  readonly value: string
  /** Inline action placed after the value. */
  readonly action: SelectConfirmationAction
}

/** Copy for an option that must be acknowledged before onSelect can run. */
/** Opt-out checkbox offered inside a {@link SelectConfirmation} dialog. */
export interface SelectConfirmationRemember {
  /** Localized checkbox label. */
  readonly label: string
  /** Invoked when the user confirms with the checkbox checked, before onSelect runs. */
  readonly onRemember: () => void
}

/** Copy for an option that must be acknowledged before onSelect can run. */
export interface SelectConfirmation {
  readonly title: string
  readonly description: string
  /** Optional labeled value shown below the description. */
  readonly detail?: SelectConfirmationDetail
  /** Optional secondary note shown below the detail. */
  readonly note?: string
  /** Optional opt-out checkbox shown below the acknowledgement. */
  readonly remember?: SelectConfirmationRemember
  readonly acknowledgeLabel: string
  readonly cancelLabel: string
  readonly confirmLabel: string
}

/** Caller-owned group name and localized heading for popup options. */
export interface SelectOptionGroup {
  readonly name: string
  readonly label: string
}

/** One option row of a popupSelect shell. */
export interface SelectOption {
  readonly id: string
  readonly label: string
  /** Optional short marker rendered as a superscript beside the label. */
  readonly badge?: string
  readonly detail?: string
  /** Equal group names share a sticky heading; groups retain first-occurrence order. */
  readonly group?: SelectOptionGroup
  /**
   * The row the shell's highlight parks on when the panel opens, so an accept
   * gesture made without looking confirms the value in use. A business package
   * that marks a row `active` for presentation alone would make that row the
   * default pick.
   */
  readonly active?: boolean
  /** Optional in-page risk gate owned by the shared popup shell. */
  readonly confirmation?: SelectConfirmation
}

/** Command-owned search copy, resolved when its popup opens. */
export interface PopupSearchLabels {
  readonly placeholder: string
  /** Empty catalog, before filtering. */
  readonly empty: string
  /** Nonempty catalog with no matching rows. */
  readonly noResults: string
}

/**
 * Business registration for the popupSelect command kind. Data is
 * self-served: options/onSelect use the business package's own protocol.
 * The provider owns the picker component; business never sees it. Both
 * callbacks receive the ClientSessionContext captured at popup open.
 */
export interface PopupSelectSpec {
  readonly kind: 'popupSelect'
  /**
   * Supply localized search copy for this opening; omitted uses the shell's generic copy.
   * @returns search placeholder and empty-state labels.
   */
  searchLabels?(): PopupSearchLabels
  options(session: ClientSessionContext, signal: AbortSignal): Promise<readonly SelectOption[]>
  onSelect(option: SelectOption, session: ClientSessionContext): void | Promise<void>
}

/**
 * Business registration for the action command kind: a bare invocation
 * consumes the trigger token and runs one client-side callback. It submits nothing, so an
 * attachment-carrying draft never refuses it.
 */
export interface ActionSpec {
  readonly kind: 'action'
  /**
   * Run the action for one session.
   * @param session - the ClientSessionContext captured at invocation.
   */
  run(session: ClientSessionContext): void
}

/** The UI behavior of a contribution or decoration. */
export type CommandUiSpec = PopupSelectSpec | ActionSpec

/**
 * One client-owned command contribution: a slash-menu entry whose behavior
 * lives entirely on the client (no host descriptor). Merged with the host
 * catalog by name — a collision with a host command fails loud at candidate
 * synthesis, never shadows. Row copy is read on every candidate pass, so a
 * locale change reaches the next menu open without re-registration.
 */
export interface CommandContribution {
  /** Command name without the leading slash (unique across contributions). */
  readonly name: string
  /** Localized menu row title; the name itself when absent. */
  label?(): string
  /** Localized menu row description; the row shows none when absent. */
  description?(): string
  /** Menu row glyph from the shared icon set. */
  readonly icon?: ComponentType<IconProps>
  /** Capability filter, called with a fresh projection per candidate pass. */
  available(session: ClientSessionContext): boolean
  /** The command's UI behavior. */
  readonly ui: CommandUiSpec
}

/**
 * A UI decoration hung on one HOST command: what its BARE invocation does on
 * this client. Not a second command — the host command keeps its catalog
 * row, its argument claim (space / argued enter), and its lifecycle logging;
 * the decoration replaces only the bare menu-pick/enter with a popup whose
 * onSelect typically submits a completed line back through command.execute.
 * A decoration never manufactures a row: a name with no host catalog entry
 * in the session's directory simply never reaches the decoration.
 */
export interface CommandDecoration {
  /** The HOST command name this decorates (without the leading slash). */
  readonly name: string
  /** Capability filter, called with a fresh projection per bare invocation. */
  available(session: ClientSessionContext): boolean
  /** The bare-invocation UI. */
  readonly ui: CommandUiSpec
}

/** The operation an input owner can perform on a Session's command picker. */
export interface CommandPopup {
  /** Close the picker without consuming the draft or taking focus. */
  dismiss(): void
}
