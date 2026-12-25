/** Select API evidence after resolving the whole Program. Each invocation belongs to exactly one compiler face. */
import type { SourceFacts, SourceRemoteBinding, SourceUse } from './source-evidence.ts'
import type { SourceFace } from '@deepseek-ai/dsh-typert-generator'

/** Temporary checker evidence used for selection only. One named signature can serve several callable properties. */
export interface ScannedFace extends SourceFacts {
  readonly snapshot: SourceFace['snapshot']
  readonly surface: SourceFace['surface']
}

/**
 * Select source dependencies of API declarations, including compiler-resolved signature references.
 * This is a source/type graph, not proof that a call executes on a runtime control-flow path.
 * @param facts - complete scan of one face.
 * @param remote - cross-face origins; only the identity on this face participates in traversal.
 * @returns the API declarations, signatures, framework sites and paths that can reach them.
 */
export function apiGraph(facts: ScannedFace, remote: readonly SourceRemoteBinding[]): SourceFacts {
  const { snapshot, surface, typeUses = [], ...output } = facts
  const files = new Set(facts.files)
  const domains = Object.values(facts.domains ?? {})
  // Without a marked entry we cannot distinguish API calls from other workspace calls.
  if (!domains.length) {
    for (const use of typeUses) files.add(use.at.file)
    return { ...output, files: [...files], typeUses }
  }
  const referencesTo = new Map<string, SourceUse[]>()
  const roots = new Set(domains)
  const reachable = new Set<string>()
  for (const binding of remote) {
    const id = facts.face === 'client' ? binding.proxy : binding.handler
    if (id) roots.add(id)
  }
  for (const use of facts.uses) {
    if (use.marks?.length || use.mount) {
      if (use.container) reachable.add(use.container)
      if (use.kind === 'super' && use.container && use.marks?.some(mark => mark.role === 'provide')) {
        const provider = snapshot.declaration(use.container)?.owner
        if (provider) roots.add(provider)
      }
    }
    for (const target of new Set([use.target, use.signatureTarget, ...use.candidates ?? []])) {
      if (!target) continue
      const list = referencesTo.get(target) ?? []
      list.push(use)
      referencesTo.set(target, list)
    }
  }
  // Use the instantiated surface of each selected map. Reopening a generic declaration here would
  // promote members that the concrete receiver does not expose.
  for (const domain of domains) for (const id of surface.get(domain) ?? []) roots.add(id)
  for (const id of roots) {
    const item = snapshot.declaration(id)
    if (item?.kind !== 'type') continue
    // Constructors are not properties of the instance type.
    for (const member of snapshot.membersOf(id)) if (member.kind === 'constructor' && !member.visibility) roots.add(member.id)
    for (const base of item.heritage ?? []) {
      roots.add(base.target)
      // A caller can use the implemented interface instead of the concrete class.
      for (const member of snapshot.membersOf(base.target)) if (!member.visibility && !member.static) roots.add(member.id)
    }
  }
  for (const root of roots) reachable.add(root)
  // Set iteration also visits new entries; recursive callers terminate at their first visit.
  for (const target of reachable) {
    for (const property of snapshot.aliasesOf(target)) {
      if (referencesTo.has(property)) reachable.add(property)
    }
    for (const use of snapshot.inheritedConstructionsOf(target)) {
      if (use.target) reachable.add(use.target)
      if (use.container) reachable.add(use.container)
    }
    for (const use of referencesTo.get(target) ?? []) if (use.container) reachable.add(use.container)
  }
  const keep = new Set(reachable)
  const types = new Set(roots)
  const uses: SourceUse[] = []
  // Target and signature origin stay distinct in each record. Either can establish a type dependency.
  for (const use of facts.uses) {
    const related = (use.target !== undefined && reachable.has(use.target))
      || (use.signatureTarget !== undefined && reachable.has(use.signatureTarget))
      || use.candidates?.some(id => reachable.has(id))
    if (!related && !use.marks?.length && !use.mount) continue
    uses.push(use)
    if (use.container) keep.add(use.container)
    if (use.target) keep.add(use.target)
    if (use.signatureTarget) keep.add(use.signatureTarget)
    for (const id of use.candidates ?? []) keep.add(id)
  }
  // Keep owners of callers for navigation, not all other methods of those classes.
  for (const id of keep) {
    const item = snapshot.declaration(id)
    if (item?.owner) keep.add(item.owner)
    if (item?.parent) keep.add(item.parent)
    for (const ref of item?.typeRefs ?? []) types.add(ref)
    for (const ref of item?.valueRefs ?? []) types.add(ref)
    for (const base of item?.heritage ?? []) types.add(base.target)
  }
  for (const id of types) {
    const item = snapshot.declaration(id)
    if (!item) continue
    keep.add(id)
    if (item.owner && !keep.has(item.owner)) types.add(item.owner)
    if (item.parent && !keep.has(item.parent)) types.add(item.parent)
    for (const member of snapshot.membersOf(id)) if (!member.visibility) types.add(member.id)
    for (const ref of item.typeRefs ?? []) types.add(ref)
    for (const ref of item.valueRefs ?? []) types.add(ref)
    for (const base of item.heritage ?? []) types.add(base.target)
  }
  // A type occurrence must not promote its containing function to a caller of the API.
  const references = typeUses.filter(site => keep.has(site.target)).map((site) => {
    files.add(site.at.file)
    if (!site.container || keep.has(site.container)) return site
    const { container: _omitted, ...location } = site
    return location
  })
  return { ...output, files: [...files], typeUses: references, declarations: facts.declarations.filter(item => keep.has(item.id)), uses }
}
