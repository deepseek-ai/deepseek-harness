/**
 * The plugin's own account of each conversation's side conversations: filled
 * from the Session list at each connection and kept in between by the `/side`
 * command's own creations and the Host's Session events, so a panel reads one
 * group without visiting the list.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

const NO_SIDES: readonly SessionId[] = Object.freeze([])

/**
 * Side conversations by source. The first ready Session list fills the
 * groups; afterwards a `/side` creation joins at once through {@link add}, a
 * side conversation the Host announces joins through `api-session/added`, and
 * a Session the Host removes leaves through `api-session/removed`. A new
 * connection replaces the list without replaying those events, so the groups
 * are filled again from every list the reconnect refresh publishes. A group's
 * published array is rebuilt only when it is read after its members changed,
 * and kept when the members are the same, so a group's identity changes only
 * with its members. Listeners are told after every membership change.
 */
export class SideGroups {
  private readonly sidesBySource = new Map<SessionId, Set<SessionId>>()
  private readonly sourceBySide = new Map<SessionId, SessionId>()
  private readonly published = new Map<SessionId, readonly SessionId[]>()
  private readonly stale = new Set<SessionId>()
  private readonly sources = new Map<SessionId, ObservableSnapshot<readonly SessionId[]>>()
  private readonly listeners = new Set<() => void>()

  /** @param ctx - Client context with the Sessions service and the Host Remote; subscriptions end with its fiber. */
  constructor(private readonly ctx: Context) {
    const { list } = ctx.sessions
    if (!this.fill()) {
      const stop = list.subscribe(() => { if (this.fill()) stop() })
      ctx.effect(() => stop, 'sidechat: group load')
    }
    ctx.on('connection/reset', () => {
      // The subscription belongs to the plugin's fiber, and a refresh that settles after the fiber ended reads nothing.
      let live = true
      const dispose = ctx.effect(() => {
        const stop = list.subscribe(() => { this.fill() })
        return () => {
          live = false
          stop()
        }
      }, 'sidechat: group refresh')
      // The refresh is single-flight, so this joins the one the Sessions service started for the new connection.
      void ctx.sessions.refresh().catch(() => undefined).then(() => {
        if (!live) return
        void dispose()
        this.fill()
      })
    })
    ctx.remote.$on('api-session/added', (summary) => {
      if (summary.origin === 'side' && summary.parentSessionId !== undefined) this.add(summary.sessionId, summary.parentSessionId)
    })
    ctx.remote.$on('api-session/removed', (sessionId) => { this.remove(sessionId) })
  }

  /**
   * Record a side conversation under its source; one already recorded changes nothing.
   * @param side - the side conversation.
   * @param source - the conversation it was forked from.
   */
  add(side: SessionId, source: SessionId): void {
    if (this.join(side, source)) this.notify()
  }

  /**
   * The side conversations of one conversation, as a stable per-id source.
   * @param source - the conversation whose panel asks.
   * @returns a source whose value is the same array until the group's members change; one shared empty array without any.
   */
  of(source: SessionId): ObservableSnapshot<readonly SessionId[]> {
    let observable = this.sources.get(source)
    if (observable === undefined) {
      observable = {
        getSnapshot: () => this.read(source),
        subscribe: (listener) => {
          this.listeners.add(listener)
          return () => { this.listeners.delete(listener) }
        },
      }
      this.sources.set(source, observable)
    }
    return observable
  }

  /** Join every side conversation of a ready list; a list that is not ready yet is not read. */
  private fill(): boolean {
    const state = this.ctx.sessions.list.getSnapshot()
    if (state.phase !== 'ready') return false
    let changed = false
    for (const row of Object.values(state.byId)) {
      if (row.origin === 'side' && row.parentId !== undefined && this.join(row.id, row.parentId)) changed = true
    }
    if (changed) this.notify()
    return true
  }

  private join(side: SessionId, source: SessionId): boolean {
    if (this.sourceBySide.has(side)) return false
    this.sourceBySide.set(side, source)
    let sides = this.sidesBySource.get(source)
    if (sides === undefined) {
      sides = new Set()
      this.sidesBySource.set(source, sides)
    }
    sides.add(side)
    this.stale.add(source)
    return true
  }

  private remove(side: SessionId): void {
    const source = this.sourceBySide.get(side)
    if (source === undefined) return
    this.sourceBySide.delete(side)
    const sides = this.sidesBySource.get(source)
    sides?.delete(side)
    if (sides?.size === 0) this.sidesBySource.delete(source)
    this.stale.add(source)
    this.notify()
  }

  private read(source: SessionId): readonly SessionId[] {
    if (this.stale.delete(source)) {
      const sides = this.sidesBySource.get(source)
      const next = sides === undefined ? NO_SIDES : [...sides]
      const previous = this.published.get(source) ?? NO_SIDES
      const same = next.length === previous.length && next.every((id, index) => id === previous[index])
      if (next === NO_SIDES) this.published.delete(source)
      else if (!same) this.published.set(source, next)
    }
    return this.published.get(source) ?? NO_SIDES
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }
}
