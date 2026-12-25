/** Authored declarations and references of a single compiler face, independent of runtime emission. */
import type { SourceLocation } from '../model/model.ts'

/** An expression or declaration range, with exclusive end coordinates. */
export interface SourceRange extends SourceLocation {
  readonly endLine: number
  readonly endColumn: number
}

/** A named declaration; members refer to their declaring type, not the receiver's type. */
export interface SourceItem {
  readonly id: string
  readonly package: string
  readonly name: string
  readonly kind: 'type' | 'function' | 'member' | 'constructor'
  readonly form?: 'class' | 'interface' | 'alias' | 'enum'
  readonly member?: 'method' | 'property' | 'get' | 'set'
  /** A property whose non-nullable type supplies a call signature, even if never called. */
  readonly callable?: true
  /** An instantiated property with no written member declaration. Its range locates the owner. */
  readonly mapped?: true
  readonly visibility?: 'private' | 'protected' | '#private'
  readonly owner?: string
  /** Enclosing declaration of a nested type member, not a direct member of its owner's API. */
  readonly parent?: string
  /** Same-face named declarations referenced by the written signature or mapped member type. */
  readonly typeRefs?: readonly string[]
  /** Same-face functions and members named by a type query, not runtime calls. */
  readonly valueRefs?: readonly string[]
  /** Written signatures in declaration order. No executable bodies or parameter defaults. */
  readonly signature?: string
  /** Ordered, disjoint [start, end) UTF-16 ranges in signature. Each target belongs to typeRefs on this face. */
  readonly signatureLinks?: readonly { readonly start: number; readonly end: number; readonly target: string }[]
  /** Documentation on the declaration, including authored tags. */
  readonly doc?: string
  readonly static?: true
  readonly at: SourceRange
  /** Name position when a decorator or modifier precedes it. */
  readonly nameAt?: SourceLocation
  /** Other written parts of a merged declaration. */
  readonly parts?: readonly { readonly package: string; readonly at: SourceRange; readonly augmentation?: string }[]
  /** The containing declared module, for an augmentation rather than an authored export. */
  readonly augmentation?: string
  /** Authored base and interface identities, resolved by the face's checker. */
  readonly heritage?: readonly { readonly kind: 'extends' | 'implements'; readonly target: string }[]
}

/** One explicit reference to a type, including in code outside the call graph. */
export interface SourceTypeUse {
  readonly target: string
  readonly at: SourceRange
  readonly package: string
  readonly kind: 'type' | 'heritage' | 'query' | 'value' | 'import' | 'export' | 'doc'
  /** Present only when the enclosing declaration is also retained. */
  readonly container?: string
  /** Display context for locations whose caller need not be exported. */
  readonly enclosing?: string
}

/** One static binding. A signature describes the call and is not another invocation. */
export interface SourceCallBinding {
  readonly target?: string
  readonly candidates?: readonly string[]
  readonly reason?: 'unresolved' | 'external' | 'multiple'
  /** A distinct declaration supplying the selected signature, not proof of the invoked member. */
  readonly signatureTarget?: string
}
