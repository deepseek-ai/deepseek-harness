/** Framework evidence shared with the API map reader, without compiler or runtime imports. */
import type { SourceLocation, TypertFace } from '@deepseek-ai/dsh-typert-generator'
import type { SourceCallBinding, SourceItem, SourceRange, SourceTypeUse } from '@deepseek-ai/dsh-typert-generator'
export type { SourceCallBinding, SourceItem, SourceRange, SourceTypeUse } from '@deepseek-ai/dsh-typert-generator'

/** One scanned source call or construction; candidates and signature origins do not add sites. */
export interface SourceUse extends SourceCallBinding {
  readonly at: SourceRange
  readonly package: string
  readonly container?: string
  readonly kind: 'call' | 'new' | 'super' | 'declaration'
  readonly marks?: readonly SourceMark[]
  /** Authored contributions on this `$mount` call; joining a generated file proves its namespace. */
  readonly mount?: readonly MountContribution[]
}

/** A framework operation identified at a source site. The role may be known when the key is not. */
export interface SourceMark {
  readonly domain: 'event' | 'service' | 'slot'
  readonly role: 'listen' | 'emit' | 'enumerate' | 'manualDispatch' | 'provide' | 'assign' | 'get' | 'inject' | 'read'
    | 'mixin' | 'accessor' | 'register' | 'registerFactory' | 'render' | 'child'
  readonly key?: string
  readonly candidates?: readonly string[]
  readonly reason?: 'unresolved' | 'multiple'
  /** Face declaring a remotely observed event. */
  readonly otherFace?: TypertFace
  readonly origin?: SourceRange
  /** Caller that writes the key when the operation itself receives a parameter. */
  readonly namedAt?: SourceRange
  readonly optional?: true
  /** Of a mixin: the Context member names it explicitly exposes. */
  readonly exposes?: readonly string[]
}

/** The role of a declaration supplied by a known framework package. */
export type SourceDomain = 'service' | 'event' | 'slot' | 'slotFactory' | 'remoteNamespaces' | 'remoteEndpoints' | 'remoteScopes'

/** Source evidence for one compiler face. A use count is never a runtime count. */
export interface SourceFacts {
  readonly face: TypertFace
  /** Presence distinguishes collected declaration signatures and documentation from older exports. */
  readonly surfaceVersion?: 1
  /** Member and signature targets are independent; callable properties do not depend on observed calls. */
  readonly callVersion?: 1
  readonly files: readonly string[]
  readonly declarations: readonly SourceItem[]
  readonly uses: readonly SourceUse[]
  /** Explicit references, distinct from invocation sites. Absent in older schema 8 exports. */
  readonly typeUses?: readonly SourceTypeUse[]
  /** Canonical declaration id for each known domain of this compiler face. */
  readonly domains?: Readonly<Partial<Record<SourceDomain, string>>>
  /** A rule names candidate service keys only; it is not proof that any key is provided. */
  readonly remoteNaming?: { readonly rule: ServiceKeyRule } | { readonly reason: string }
}

/** An emitted Client proxy's identity and its authoritative Host invocation. */
export interface SourceRemoteBinding {
  readonly proxy: string
  readonly invocation: string
  readonly namespace: string
  readonly method: string
  readonly host: SourceLocation
  readonly handler?: string
  /** The emitted invocation uses a stream. */
  readonly stream?: true
}

/** One checkout's source facts. Remote uses are the ordinary uses joined to bindings. */
export interface SourceApiMap {
  readonly faces: readonly SourceFacts[]
  readonly remote: readonly SourceRemoteBinding[]
}

/** One contribution that a mount call names. */
export interface MountContribution {
  /** Declaration file whose default export the contribution is; absent when the source does not show one. */
  readonly file?: string
  readonly at: SourceLocation
}

/** A candidate namespace key from the Context type, or from registration evidence in historical exports. */
export type ServiceKeyRule = MappedServiceKeyRule | RegisteredServiceKeyRule

/** A remapped key in a declaration inherited by the service map, not a runtime provider. */
export interface MappedServiceKeyRule {
  readonly basis: 'mapped'
  readonly prefix: string
  readonly template: string
  readonly declaration: SourceLocation
}

/** Registration sites supplied by historical schema 8 exports. */
export interface RegisteredServiceKeyRule {
  /** Literal prefix, including the separator written by the provider. */
  readonly prefix: string
  /** The template as written, without backquotes. */
  readonly template: string
  readonly declaration: SourceLocation
  /** `argument`: written in the `super` call; `return`: the sole statement of the function that the `super` call calls. */
  readonly basis: 'argument' | 'return'
  /** The provider class's `super(ctx, key)` call. */
  readonly registration: SourceLocation
  /** The class whose instances take the templated key. */
  readonly provider: string
  /** The root class, whose code constructs the provider at `construction`. */
  readonly constructedBy: string
  readonly construction: SourceLocation
  /** The root's `super(ctx, key)` call, and the `Context` member whose value declares `TypertClientRemote.$mount`. */
  readonly root: { readonly key: string; readonly at: SourceLocation; readonly declaration?: SourceLocation }
}
