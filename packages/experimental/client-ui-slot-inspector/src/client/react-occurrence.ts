/** Read rendered Slot and Factory occurrence data from React's Fiber tree. */

interface FiberNode {
  readonly tag: number
  readonly memoizedProps: unknown
  readonly return: FiberNode | null
  readonly child: FiberNode | null
  readonly sibling: FiberNode | null
  readonly alternate?: unknown
  readonly stateNode?: unknown
}

/** One registration rendered inside a Slot occurrence. */
export interface SlotOccurrenceEntryInfo {
  /** List/keyed/hoc registration id, when declared. */
  readonly id?: string
  /** Keyed/hoc dispatch key, when declared. */
  readonly key?: string
  /** List or hoc ordering value, when declared. */
  readonly order?: number
  /** Shadowing priority, defaulting to 0. */
  readonly priority: number
  /** Owning Loader package, when present. */
  readonly module?: string
  /** Registrant recorded at registration time, when present. */
  readonly registrant?: string
}

/** React-derived data for one rendered Slot occurrence. */
export interface SlotOccurrenceInfo {
  /** Occurrence family. */
  readonly type: 'slot'
  /** Owner props passed at the render call. */
  readonly renderProps: Readonly<object>
  /** Package that issued this occurrence's render call, when present. */
  readonly ownerModule?: string
  /** Registrations rendered in this occurrence. */
  readonly entries: readonly SlotOccurrenceEntryInfo[]
}

/** React-derived data for one rendered Factory occurrence. */
export interface FactoryOccurrenceInfo {
  /** Occurrence family. */
  readonly type: 'factory'
  /** Input props passed at the render call. */
  readonly renderProps: Readonly<object>
  /** Package that issued this occurrence's render call, when present. */
  readonly ownerModule?: string
  /** Package owning the Factory definition, when present. */
  readonly module?: string
  /** Registrant of the Factory definition, when present. */
  readonly registrant?: string
}

/** React-derived data for one rendered occurrence. */
export type ReactOccurrenceInfo = SlotOccurrenceInfo | FactoryOccurrenceInfo

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isObjectLike(value: unknown): value is object {
  return typeof value === 'object' && value !== null
}

function isFiberNode(value: unknown): value is FiberNode {
  return isRecord(value)
    && typeof value['tag'] === 'number'
    && 'memoizedProps' in value
    && 'return' in value
    && 'child' in value
    && 'sibling' in value
}

function fiberOf(element: Element): FiberNode | undefined {
  for (const key of Object.getOwnPropertyNames(element)) {
    if (!key.startsWith('__reactFiber$')) continue
    const value: unknown = Object.getOwnPropertyDescriptor(element, key)?.value
    if (isFiberNode(value)) return value
  }
  return undefined
}

function propsOf(fiber: FiberNode): Record<string, unknown> | undefined {
  return isRecord(fiber.memoizedProps) ? fiber.memoizedProps : undefined
}

function parentOf(fiber: FiberNode): FiberNode | undefined {
  const parent: unknown = fiber.return
  return isFiberNode(parent) ? parent : undefined
}

function childOf(fiber: FiberNode): FiberNode | undefined {
  const child: unknown = fiber.child
  return isFiberNode(child) ? child : undefined
}

function siblingOf(fiber: FiberNode): FiberNode | undefined {
  const sibling: unknown = fiber.sibling
  return isFiberNode(sibling) ? sibling : undefined
}

function alternateOf(fiber: FiberNode): FiberNode | undefined {
  const alternate: unknown = fiber.alternate
  return isFiberNode(alternate) ? alternate : undefined
}

function committedFiber(fiber: FiberNode): FiberNode | undefined {
  const alternate = alternateOf(fiber)
  if (alternate === undefined) return fiber
  let a = fiber
  let b = alternate
  for (;;) {
    const parentA = parentOf(a)
    if (parentA === undefined) break
    const parentB = alternateOf(parentA)
    if (parentB === undefined) {
      const nextParent = parentOf(parentA)
      if (nextParent === undefined) break
      a = nextParent
      continue
    }
    if (parentA.child === parentB.child) {
      for (let child = childOf(parentA); child !== undefined; child = siblingOf(child)) {
        if (child === a) return fiber
        if (child === b) return alternate
      }
      return undefined
    }
    if (a.return !== b.return) {
      a = parentA
      b = parentB
    } else {
      let found = false
      for (let child = childOf(parentA); child !== undefined; child = siblingOf(child)) {
        if (child === a) {
          found = true
          a = parentA
          b = parentB
          break
        }
        if (child === b) {
          found = true
          b = parentA
          a = parentB
          break
        }
      }
      if (!found) {
        for (let child = childOf(parentB); child !== undefined; child = siblingOf(child)) {
          if (child === a) {
            found = true
            a = parentB
            b = parentA
            break
          }
          if (child === b) {
            found = true
            b = parentB
            a = parentA
            break
          }
        }
      }
      if (!found) return undefined
    }
    if (alternateOf(a) !== b) return undefined
  }
  if (a.tag !== 3) return undefined
  const stateNode = a.stateNode
  if (!isRecord(stateNode)) return undefined
  return stateNode['current'] === a ? fiber : alternate
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value !== '' ? value : undefined
}

function moduleOf(owner: Record<string, unknown>): string | undefined {
  return stringField(owner, 'module')
}

function isSlotOutletProps(props: Record<string, unknown>): boolean {
  return typeof props['slotKey'] === 'string'
    && isObjectLike(props['ownerProps'])
    && typeof props['moduleName'] === 'string'
    && 'opts' in props
    && 'declaredInline' in props
}

function isRootOutletProps(props: Record<string, unknown>): boolean {
  const keys = Object.keys(props)
  return keys.length === 1 && keys[0] === 'ownerProps' && isObjectLike(props['ownerProps'])
}

function isFactoryOutletProps(props: Record<string, unknown>): boolean {
  return typeof props['name'] === 'string'
    && isObjectLike(props['inputProps'])
    && isRecord(props['caller'])
}

function isOccurrenceOutletProps(props: Record<string, unknown>): boolean {
  return isSlotOutletProps(props) || isRootOutletProps(props) || isFactoryOutletProps(props)
}

function objectField(record: Record<string, unknown>, key: string): Readonly<object> | undefined {
  const value = record[key]
  return isObjectLike(value) ? value : undefined
}

function isEntryProps(props: Record<string, unknown>): boolean {
  return 'entry' in props
    && 'slotInjected' in props
    && isObjectLike(props['ownerProps'])
    && 'hookContext' in props
    && 'hasHookContext' in props
}

function entryInfo(entry: unknown): SlotOccurrenceEntryInfo | undefined {
  if (!isRecord(entry)) return undefined
  const options = isRecord(entry['options']) ? entry['options'] : {}
  const id = stringField(options, 'id')
  const key = stringField(options, 'key')
  const order = typeof options['order'] === 'number' ? options['order'] : undefined
  const priority = typeof options['priority'] === 'number' ? options['priority'] : 0
  const module = stringField(entry, 'module')
  const registrant = stringField(entry, 'registrant')
  return {
    priority,
    ...(id === undefined ? {} : { id }),
    ...(key === undefined ? {} : { key }),
    ...(order === undefined ? {} : { order }),
    ...(module === undefined ? {} : { module }),
    ...(registrant === undefined ? {} : { registrant }),
  }
}

function childrenOf(fiber: FiberNode): FiberNode[] {
  const children: FiberNode[] = []
  for (let child = childOf(fiber); child !== undefined; child = siblingOf(child)) children.push(child)
  return children
}

function pushChildren(stack: FiberNode[], fiber: FiberNode): void {
  const children = childrenOf(fiber)
  for (let index = children.length - 1; index >= 0; index -= 1) {
    const child = children[index]
    if (child !== undefined) stack.push(child)
  }
}

function collectEntries(outlet: FiberNode): SlotOccurrenceEntryInfo[] {
  const entries: SlotOccurrenceEntryInfo[] = []
  const seenEntries = new WeakSet<object>()
  const stack: FiberNode[] = []
  pushChildren(stack, outlet)
  while (stack.length > 0) {
    const fiber = stack.pop()
    if (fiber === undefined) break
    const props = propsOf(fiber)
    if (props !== undefined && isOccurrenceOutletProps(props)) {
      continue
    }
    if (props !== undefined && isEntryProps(props)) {
      const entry = props['entry']
      if (isObjectLike(entry) && !seenEntries.has(entry)) {
        seenEntries.add(entry)
        const info = entryInfo(entry)
        if (info !== undefined) entries.push(info)
      }
    }
    pushChildren(stack, fiber)
  }
  return entries
}

function findSlotContext(fiber: FiberNode, root: boolean): {
  readonly ownerProps: Readonly<object>
  readonly ownerModule?: string
  readonly outlet: FiberNode
} | undefined {
  for (let current: FiberNode | undefined = fiber; current !== undefined; current = parentOf(current)) {
    const props = propsOf(current)
    if (props === undefined) continue
    if (isSlotOutletProps(props)) {
      const ownerProps = objectField(props, 'ownerProps')
      if (ownerProps === undefined) continue
      const ownerModule = stringField(props, 'moduleName')
      return {
        ownerProps,
        ...(ownerModule === undefined ? {} : { ownerModule }),
        outlet: current,
      }
    }
    if (root && isRootOutletProps(props)) {
      const ownerProps = objectField(props, 'ownerProps')
      if (ownerProps === undefined) continue
      return {
        ownerProps,
        outlet: current,
      }
    }
  }
  return undefined
}

function findFactoryOutlet(fiber: FiberNode, name: string): {
  readonly outlet: FiberNode
  readonly inputProps: Readonly<object>
  readonly ownerModule?: string
} | undefined {
  for (let current: FiberNode | undefined = fiber; current !== undefined; current = parentOf(current)) {
    const props = propsOf(current)
    if (props === undefined || props['name'] !== name || !isFactoryOutletProps(props)) continue
    const inputProps = objectField(props, 'inputProps')
    if (inputProps === undefined) continue
    const caller = props['caller']
    const ownerModule = isRecord(caller) ? moduleOf(caller) : undefined
    return {
      outlet: current,
      inputProps,
      ...(ownerModule === undefined ? {} : { ownerModule }),
    }
  }
  return undefined
}

function findFactoryDefinition(outlet: FiberNode, name: string): Record<string, unknown> | undefined {
  const stack: FiberNode[] = []
  pushChildren(stack, outlet)
  while (stack.length > 0) {
    const fiber = stack.pop()
    if (fiber === undefined) break
    const props = propsOf(fiber)
    const definition = props?.['definition']
    if (isRecord(definition) && definition['name'] === name && typeof definition['scope'] === 'string') {
      return definition
    }
    pushChildren(stack, fiber)
  }
  return undefined
}

/**
 * Read occurrence data from the DOM anchor's React Fiber tree.
 * @param element - Rendered `[data-slot]` or `[data-slot-factory]` anchor.
 * @returns React-derived occurrence data, or undefined when the Fiber layout is unavailable.
 */
export function readOccurrenceDetails(element: Element): ReactOccurrenceInfo | undefined {
  if (!element.isConnected) return undefined
  const fiber = fiberOf(element)
  if (fiber === undefined) return undefined
  const current = committedFiber(fiber)
  if (current === undefined) return undefined
  const factoryName = element.getAttribute('data-slot-factory')
  if (factoryName !== null && factoryName !== '') {
    const outlet = findFactoryOutlet(current, factoryName)
    if (outlet === undefined) return undefined
    const definition = findFactoryDefinition(outlet.outlet, factoryName)
    const module = definition === undefined ? undefined : moduleOf(definition)
    const registrant = definition === undefined ? undefined : stringField(definition, 'registrant')
    return {
      type: 'factory',
      renderProps: outlet.inputProps,
      ...(outlet.ownerModule === undefined ? {} : { ownerModule: outlet.ownerModule }),
      ...(module === undefined ? {} : { module }),
      ...(registrant === undefined ? {} : { registrant }),
    }
  }
  const root = element.getAttribute('data-slot') === 'root'
  const context = findSlotContext(current, root)
  if (context === undefined) return undefined
  return {
    type: 'slot',
    renderProps: context.ownerProps,
    ...(context.ownerModule === undefined ? {} : { ownerModule: context.ownerModule }),
    entries: collectEntries(context.outlet),
  }
}
