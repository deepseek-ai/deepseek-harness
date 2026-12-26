/** Client menu contributions and explicit gesture targets. */
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PaneId, TabRecord } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { HTMLAttributes } from 'react'

/** DOM handlers bound to an explicit object; existing handlers can prevent menu activation. */
export type ContextMenuTriggerProps = Pick<HTMLAttributes<HTMLElement>, 'onContextMenu' | 'onKeyDown' | 'tabIndex'>

/** Functions supplied by the globally injected useContextMenu hook. */
export interface ContextMenuBindings {
  /**
   * Bind an object or deferred business target to one element. This is an ordinary function, safe in loops.
   * @param target - Object captured when the gesture runs; undefined retains native behavior.
   * @param handlers - Existing handlers run first and can cancel with preventDefault().
   * @param opener - Instance id published as {@link ContextMenus.opener} while the popup this element opened is up.
   * @returns Combined pointer and keyboard handlers plus a keyboard focus stop.
   */
  getTriggerProps: (
    target: ContextMenuTarget | (() => ContextMenuTarget) | undefined, handlers?: ContextMenuTriggerProps, opener?: string,
  ) => ContextMenuTriggerProps
}

/** Read menu gesture bindings owned by the current menu plugin lifetime. */
export type UseContextMenu = () => ContextMenuBindings

/** External plugins extend this map with their own target families. */
export interface ContextMenuTargetMap {
  session: { readonly sessionId: SessionId; readonly displayTitle: string }
  file: { readonly sessionId: SessionId; readonly path: string; readonly hostId?: string; readonly line?: number; readonly paneId?: PaneId }
  directory: { readonly sessionId: SessionId; readonly path: string; readonly hostId?: string }
  url: { readonly sessionId: SessionId; readonly url: string }
  image: {
    readonly sessionId?: SessionId
    readonly url: string
    readonly name?: string
    readonly mediaType?: string
    readonly path?: string
    readonly hostId?: string
  }
  tab: { readonly sessionId: SessionId; readonly paneId: PaneId; readonly tab: TabRecord }
}

/** Captured target; changing selection never changes an open menu's target. */
export type ContextMenuTarget = {
  [K in keyof ContextMenuTargetMap]: { readonly kind: K; readonly value: ContextMenuTargetMap[K] }
}[keyof ContextMenuTargetMap]
/** Owner data for the shared ellipsis button; labels are already localized. */
export interface ContextMenuButtonProps {
  readonly target: ContextMenuTarget
  readonly label: string
  /**
   * Control geometry, styled by this package. `sm` is the compact toolbar control: a 28px square around a 15px
   * secondary glyph, with a label tooltip. `row` is a list-row action: a 24px target whose margins keep a 16px layout
   * footprint, around a 14px tertiary glyph, without a tooltip. Omission renders an unstyled native button without a
   * tooltip, whose geometry the surrounding container supplies.
   */
  readonly size?: 'sm' | 'row'
  /** Instance id shared with the owner's gesture trigger, so both mark the same opener; omission uses this button's own id. */
  readonly opener?: string | undefined
}

/** Pointer position in CSS pixels; keyboard gestures use the trigger's bottom edge. */
export interface MenuPoint { readonly x: number; readonly y: number }
/** Keyed icon renderer and optional image URL captured with the action. */
export interface ContextMenuIcon {
  readonly key: string
  readonly src?: string
}
/** Client presentation fields; callbacks stay in the registry. */
export interface MenuActionView {
  readonly id: string
  readonly label: string
  /** Command identity for live shortcut display only; selection still invokes this action’s run callback. */
  readonly commandId?: ShortcutCommandId
  readonly disabled?: boolean
  readonly icon?: ContextMenuIcon
  readonly danger?: boolean
  readonly separatorBefore?: boolean
  /** Render after legacy component contributions in the shared Web popup. */
  readonly afterContent?: boolean
  readonly children?: readonly MenuActionView[]
}
/** A contribution can decline, return actions immediately, or resolve metadata asynchronously. */
export interface MenuAction extends Omit<MenuActionView, 'children'> {
  readonly children?: readonly MenuAction[]
  /** Localized operation and recovery guidance when execution rejects. */
  readonly failureLabel?: string
  /** Execute against the captured target. Reject for a visible failure; cancellation resolves normally. */
  readonly run?: () => void | Promise<void>
}
/** A namespaced contribution, ordered within its target family. */
export interface MenuContribution<K extends keyof ContextMenuTargetMap> {
  readonly id: string
  readonly target: K
  readonly order: number
  /**
   * Reactive inputs that re-resolve actions for the same captured target.
   * @param target - clicked object.
   * @returns sources owned by the contributing feature; unsubscribed on dismissal or unload.
   */
  observe?(target: ContextMenuTargetMap[K]): readonly ObservableSnapshot<unknown>[]
  /**
   * @param target - clicked object.
   * @param signal - aborted on dismissal, plugin unload, or a newer observed preparation.
   * @returns available actions.
   */
  resolve(target: ContextMenuTargetMap[K], signal: AbortSignal): readonly MenuAction[] | Promise<readonly MenuAction[]>
}
/** Independent menu occurrence used by custom renderers and embedded menus. */
export interface MenuResolution {
  /** Read a new immutable presentation after each provider settles, updates, or is withdrawn. */
  readonly source: ObservableSnapshot<readonly MenuActionView[]>
  /** Settles when all opening contributions have completed or been withdrawn. */
  readonly ready: Promise<void>
  /**
   * Select once; disposed or removed contributions cannot execute.
   * @param id - resolved action id.
   */
  select(id: string): void
  /** Cancel metadata queries and discard callbacks. */
  dispose(): void
}
/** Client capability used equally by built-in and external plugins. */
export interface ContextMenus {
  /** Captured target of the shared popup; null after dismissal. */
  readonly active: ObservableSnapshot<ContextMenuTarget | null>
  /** Instance id of the element that opened the shared popup; null when it was opened without one and after dismissal. */
  readonly opener: ObservableSnapshot<string | null>
  /** Target kinds with registered contributions; updates synchronously on registration and withdrawal, without resolving actions. */
  readonly registeredKinds: ObservableSnapshot<readonly (keyof ContextMenuTargetMap)[]>
  /**
   * Register for subsequent openings; unloading withdraws actions and aborts their queries. Duplicate ids within a target fail.
   * @param contribution - target provider.
   * @returns unregister.
   */
  register<K extends keyof ContextMenuTargetMap>(contribution: MenuContribution<K>): () => void
  /**
   * Open the single shared popup; a repeated gesture on the same target within 4 CSS pixels closes it instead.
   * @param target - captured object.
   * @param point - viewport position.
   * @param options - set by a toggling control such as `contextMenu.button`: its opener id is published
   * and replaces the repeated-gesture check.
   */
  open(target: ContextMenuTarget, point: MenuPoint, options?: { readonly opener: string }): void
  /**
   * Resolve an embedded menu without opening the shared popup.
   * @param target - captured object.
   * @returns owned occurrence.
   */
  resolve(target: ContextMenuTarget): MenuResolution
  /** Close the shared popup and cancel its metadata queries. */
  close(): void
  /**
   * Show localized feedback outside the originating surface.
   * @param text - localized message.
   * @param success - successful action.
   * @param action - optional text action retained by this notice; rejects with localized failure feedback.
   */
  notify(text: string, success?: boolean, action?: {
    readonly label: string
    readonly run: () => void | Promise<void>
    readonly failureLabel: string
  }): void
}
