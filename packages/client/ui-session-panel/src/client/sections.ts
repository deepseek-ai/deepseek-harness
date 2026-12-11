/** Projection of custom section slot registrations and registered activities into the unified panel roster, in the reader's order. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { resolveSlotLabel, type StoredEntry } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionPanelActivity } from './activities.ts'
import type { SessionPanelSection } from './slots.ts'

const SECTION_SLOT = 'conversation.session.panel.section'

/** Default panel sort order for an activity that does not declare one. */
const DEFAULT_ACTIVITY_ORDER = 200

/** Id of the built-in Environment section, which always shows first and cannot be moved. */
export const ENVIRONMENT_SECTION_ID = 'environment'

/** localStorage key of the section order the reader chose: section ids, first to last. */
export const SECTION_ORDER_STORAGE_KEY = 'dsh.sessionPanel.sectionOrder'

/**
 * Project live custom section registrations and registered activities in
 * display order. An unlabeled entry cannot be titled; it is reported and left
 * out. When both a custom section slot and an activity declare the same id,
 * the custom section slot wins so every rendered section key stays unique.
 * @param entries - shadowing winners of the section list in ledger order.
 * @param report - receives one message per unlabeled registration.
 * @param activities - registered activities in registration order.
 * @returns sections ordered by ascending `order`, then registration order.
 */
export function projectSections(
  entries: readonly StoredEntry[],
  report: (message: string) => void,
  activities: readonly SessionPanelActivity[] = [],
): readonly SessionPanelSection[] {
  const rows: (SessionPanelSection & { readonly order: number })[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    /* v8 ignore next -- list registration validates id at load. */
    const id = entry.options.id ?? ''
    const label = resolveSlotLabel(entry.options.label)
    if (label === undefined || label === '') {
      report(`ui-session-panel: section "${id}" from ${entry.registrant ?? 'an unknown registrant'} has no label and is not shown`)
      continue
    }
    seen.add(id)
    rows.push({ id, label, kind: 'slot', order: entry.options.order ?? 0 })
  }
  for (const activity of activities) {
    if (seen.has(activity.id)) continue
    const label = activity.title()
    if (label === '') {
      report(`ui-session-panel: activity "${activity.id}" has no title and is not shown`)
      continue
    }
    seen.add(activity.id)
    rows.push({ id: activity.id, label, kind: 'activity', order: activity.order ?? DEFAULT_ACTIVITY_ORDER })
  }
  return rows.sort((a, b) => a.order - b.order).map(({ id, label, kind }) => ({ id, label, kind }))
}

/**
 * Put sections in the order the reader chose, after the Environment section,
 * which always comes first. The other sections the choice names come in its
 * order; one it does not name, such as one registered since, follows the
 * section it follows among them in the registered order, or leads them when
 * nothing precedes it there. Ids the choice names that no section has are
 * ignored, as is the place the choice gives Environment.
 * @param sections - sections in registered order.
 * @param preferred - section ids in the reader's order.
 * @returns the sections in display order; the same array when that is the registered order's.
 */
export function orderSections(
  sections: readonly SessionPanelSection[], preferred: readonly string[],
): readonly SessionPanelSection[] {
  const environment = sections.find(section => section.id === ENVIRONMENT_SECTION_ID)
  const rest = environment === undefined ? sections : sections.filter(section => section !== environment)
  const byId = new Map(rest.map(section => [section.id, section]))
  const ordered = [...new Set(preferred)].flatMap(id => byId.get(id) ?? [])
  if (ordered.length === 0) return environment === undefined || sections[0] === environment ? sections : [environment, ...rest]
  const named = new Set(ordered)
  let anchor: SessionPanelSection | undefined
  for (const section of rest) {
    if (!named.has(section)) ordered.splice(anchor === undefined ? 0 : ordered.indexOf(anchor) + 1, 0, section)
    anchor = section
  }
  return environment === undefined ? ordered : [environment, ...ordered]
}

/** The section roster the panel draws, and the reader's reordering of it. */
export interface SectionSource extends ObservableSnapshot<readonly SessionPanelSection[]> {
  /**
   * Move a section beside another and persist the resulting order of every
   * live section. No effect when either id is not a live section, both are
   * the same one, or the section to move is Environment.
   * @param id - section to move.
   * @param target - section it lands beside.
   * @param placement - the side of the target it lands on; a section always lands after Environment.
   */
  readonly move: (id: string, target: string, placement: 'before' | 'after') => void
}

const NO_ACTIVITIES: readonly SessionPanelActivity[] = []

/**
 * Observable section roster in the reader's order: recomputed when the
 * section list's ledger, the registered activities, the active locale,
 * or the stored order changes, and identity-stable between changes. A stored
 * value that is not a list of strings counts as no choice.
 * @param ctx - client context whose slot registry and locale the roster follows.
 * @param registeredActivities - optional observable list of registered activities.
 * @returns the section source.
 */
export function sectionSource(
  ctx: ClientContext,
  registeredActivities?: ObservableSnapshot<readonly SessionPanelActivity[]>,
): SectionSource {
  const stored = createSnapshotStore<unknown>([], { persist: { name: SECTION_ORDER_STORAGE_KEY } })
  let version = -1
  let revision = -1
  let choice: unknown
  let activities: readonly SessionPanelActivity[] | undefined
  let sections: readonly SessionPanelSection[] = []
  const getSnapshot = (): readonly SessionPanelSection[] => {
    const nextVersion = ctx.slots.getVersion(SECTION_SLOT)
    const nextRevision = ctx.locale.getSnapshot().revision
    const nextChoice = stored.getSnapshot()
    const nextActivities = registeredActivities?.getSnapshot() ?? NO_ACTIVITIES
    if (nextVersion !== version || nextRevision !== revision || nextChoice !== choice || nextActivities !== activities) {
      const reportOnce = version !== nextVersion || activities !== nextActivities
      version = nextVersion
      revision = nextRevision
      choice = nextChoice
      activities = nextActivities
      const preferred = Array.isArray(nextChoice) ? nextChoice.filter((id): id is string => typeof id === 'string') : []
      sections = orderSections(projectSections(ctx.slots.entriesOfSlot(SECTION_SLOT), (message) => {
        if (reportOnce) console.error(message)
      }, nextActivities), preferred)
    }
    return sections
  }
  return {
    getSnapshot,
    subscribe: (listener) => {
      const offs = [
        ctx.slots.subscribe(SECTION_SLOT, listener),
        ctx.locale.subscribe(listener),
        stored.subscribe(listener),
        ...registeredActivities === undefined ? [] : [registeredActivities.subscribe(listener)],
      ]
      return () => {
        for (const off of offs) off()
      }
    },
    move: (id, target, placement) => {
      const ids = getSnapshot().map(section => section.id)
      if (id === target || id === ENVIRONMENT_SECTION_ID || !ids.includes(id) || !ids.includes(target)) return
      const rest = ids.filter(other => other !== id)
      rest.splice(rest.indexOf(target) + (placement === 'after' || target === ENVIRONMENT_SECTION_ID ? 1 : 0), 0, id)
      stored.set(rest)
    },
  }
}
