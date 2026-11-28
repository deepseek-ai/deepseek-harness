/** The custom MCP server form, list, and import that cross the `connectors` Remote, and its Remote failures. */
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** How the manager reaches the server. */
export type Transport = 'streamable-http' | 'stdio'
/** How a remote server authenticates. */
export type AuthKind = 'none' | 'token' | 'oauth'

/** One header or environment row; a secret row keeps its stored reference until a new value replaces it. */
export interface DraftRow {
  readonly key: string
  readonly value: string
  readonly secret: boolean
  readonly ref?: string | undefined
}

/** Every field the form edits. */
export interface ServerDraft {
  readonly name: string
  readonly transport: Transport
  readonly url: string
  readonly headers: readonly DraftRow[]
  readonly command: string
  readonly args: readonly string[]
  readonly env: readonly DraftRow[]
  readonly cwd: string
  readonly auth: AuthKind
  readonly token: string
  readonly tokenRef?: string | undefined
  readonly clientId: string
  readonly scope: string
}

/** A reason the form refuses to save; each has a `problem.<kind>` dictionary entry. */
export type DraftProblem =
  | 'name-invalid' | 'name-taken' | 'url-invalid' | 'command-missing' | 'token-missing'
  | 'row-key-missing' | 'row-key-duplicate' | 'row-key-reserved' | 'row-secret-missing' | 'authorization-header' | 'name-oauth'

/** The server row config to write, and the secret values to store under the references it uses. */
export interface DraftEntry {
  readonly entry: Readonly<Record<string, JsonValue>>
  readonly secrets: readonly { readonly ref: string; readonly value: string }[]
}

/**
 * Whether one MCP server row runs: `on` for a row that is switched on and runs, `off` for one that is switched off, and
 * `failed`, with the reason, for one that is switched on and does not run.
 */
export type CustomServerStatus =
  | { readonly state: 'on' | 'off' }
  | { readonly state: 'failed'; readonly error: string }

/** One MCP server row of the profile's composition, with whether it runs. */
export type CustomServerView = CustomServerStatus & {
  /** The row id, which names the row in a change. */
  readonly id: string
  /** The server name, or the row id when the row's config carries no `serverName` string. */
  readonly name: string
  /**
   * The row's config, or undefined when the form cannot edit it: the config carries no `serverName` string, names a
   * transport the form does not know, or holds a `!!js` expression.
   */
  readonly raw?: Readonly<Record<string, JsonValue>> | undefined
  /**
   * Whether a layer other than the profile patch adds the row, such as a bundle; such a row can be edited and switched
   * but not removed.
   */
  readonly inherited: boolean
}

/** The servers the tab lists, or that the profile cannot hold custom servers. */
export type CustomServersList =
  | { readonly available: false }
  | {
    readonly available: true
    /** A digest of the listed rows' ids, configs, and switches, which a change must name. */
    readonly revision: string
    readonly servers: readonly CustomServerView[]
  }

/** A tool whose MCP server configuration the import reads. */
export type ImportSourceKind = 'codex' | 'claude-code'

/**
 * Why a found server cannot be imported; each kind has an `import.blocked.<kind>` dictionary entry. `detail` is the
 * unsupported `type` for `transport`, the configuration field for `helper` and `entry`, the `auth` value for `auth`,
 * the environment id for `environment`, the holder's name for `name-taken`, and the reference name for `foreign-ref`.
 */
export type ImportBlock =
  | { readonly kind: 'app-entry' | 'client-secret' | 'template' | 'directory' | 'schema' }
  | {
    readonly kind: 'transport' | 'helper' | 'auth' | 'environment' | 'entry' | 'name-taken' | 'foreign-ref'
    readonly detail: string
  }
  | { readonly kind: 'draft'; readonly problems: readonly DraftProblem[] }

/**
 * A fact the preview states about an importable server: the source tool has it switched off, the import probes it for
 * an authorization requirement, it signs in through OAuth, or its OAuth client is registered in advance.
 */
export type ImportNote = 'disabled' | 'probe' | 'oauth' | 'client-id'

/** A credential reference the imported row reads and the import does not store. */
export interface ImportReference {
  readonly name: string
  /** Whether a value resolves now. */
  readonly configured: boolean
  /** Whether the server form shows a secret field that stores a value under this name. */
  readonly fillable: boolean
}

/** One server a source file holds, as the preview lists it; header and environment values stay on the Host. */
export interface ImportItem {
  /** Names the item in an import request. */
  readonly id: string
  /** A keyed digest of what the import would write, which an import request repeats. */
  readonly digest: string
  readonly name: string
  /** The project directory of a Claude Code local-scope server. */
  readonly project?: string | undefined
  /** Absent when the source entry names no transport the import can read. */
  readonly transport?: Transport | undefined
  /** The command line or the URL as the import would write it, or an empty string when the entry holds neither. */
  readonly target: string
  /** The environment variable names of a command, or the header names of a remote server. */
  readonly keys: readonly string[]
  readonly blocked?: ImportBlock | undefined
  readonly notes: readonly ImportNote[]
  readonly references: readonly ImportReference[]
}

/**
 * One source file of a scan: absent, unreadable because the file cannot be read (`access`) or does not parse into
 * the expected tables (`syntax`), or read with the servers it holds.
 */
export type ImportSource = { readonly kind: ImportSourceKind; readonly path: string } & (
  | { readonly state: 'missing' }
  | { readonly state: 'unreadable'; readonly reason: 'access' | 'syntax' }
  | { readonly state: 'read'; readonly servers: readonly ImportItem[] })

/** One previewed item to import, with the digest the preview gave it. */
export interface ImportPick {
  readonly id: string
  readonly digest: string
}

/**
 * What became of one picked item. `skipped` wrote nothing: the item is gone, differs from its preview, or cannot be
 * imported. `failed` carries the first refused step: a refused row write leaves no row, and a secret the credentials
 * service refuses to store leaves the written row without that value. Every other status wrote the row and its
 * secrets: `sign-in` when it signs in through OAuth, `unconfirmed` when the probe did not answer whether it requires
 * authorization, `sign-in-unavailable` when the probe found the requirement and the row could not take OAuth, and
 * `missing-value` when the named references resolve to no value.
 */
export type ImportOutcome =
  | { readonly status: 'imported' | 'sign-in' | 'unconfirmed' | 'sign-in-unavailable' | 'skipped' }
  | { readonly status: 'missing-value'; readonly references: readonly string[] }
  | { readonly status: 'failed'; readonly message: string }

/** The outcome of the picked item `id`. */
export type ImportResult = ImportOutcome & { readonly id: string }

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /**
     * The server rows changed after the caller read them; the caller waits for the next list before the next change.
     * `server` names the server as the change did: the draft's name for a save, the row id for a removal or a switch.
     */
    'connectors/conflict': { readonly server: string }
    /**
     * The Host refused one step of a custom server change, which stopped there; the message names the refusal.
     * `server` names the server as the change did, and is empty for an import scan or request, which names no one server.
     */
    'connectors/refused': { readonly server: string }
  }
}
