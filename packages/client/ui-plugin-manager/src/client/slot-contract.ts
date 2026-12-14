/**
 * The slots the Plugins page declares for other plugins. Three carry a
 * plugin's own configuration: the official plugins listed beside the official
 * bundles, one bundle's configuration on its page, and one row's configuration
 * opened from that row. Three more take contributions to any detail page —
 * its head actions, the badges beside its title, and the sections under its
 * own content — from a plugin that has something to say about bundles, rows,
 * or official plugins it does not own. A registrant merges this contract with
 * `import type` and registers through `ctx.slots`; it never imports this
 * package at runtime.
 *
 * A contributed tab, such as Discover, installs and updates through the page's own dialogs, and opens a page of its
 * own under a crumb the Plugins page draws in place of its header and tabs.
 *
 * Entries accept `page` for the form with its own save control and `summary`
 * for an official card's one-liner or a row's missing-description fallback.
 * Bundle configuration renders only `page`. A detail contribution is rendered
 * with the subject of the open page and decides from it whether to render at
 * all. The page draws the title, icon, and crumb itself.
 */

import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BundleInfo } from '@deepseek-ai/dsh-api-remotes/client'
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'

/** The view the page asks a configuration entry for. */
export interface PluginConfigViewProps {
  /** `summary` renders the one-liner alone, as text or inline nodes; `page` renders the form with its save control. */
  readonly view: 'summary' | 'page'
  /** Host-owned configuration values and write actions for this page's entry. */
  readonly form?: ConfigPageForm | undefined
}

/** One row of a bundle as a detail contribution sees it. */
export interface PluginRowRef {
  /** The row id as the bundle's patch declares it. */
  readonly rowId: string
  /** The module the row names. */
  readonly moduleName: string
  /** Whether the row's entry runs. */
  readonly enabled: boolean
}

/** One bundle as a detail contribution sees it: the facts a contribution decides on, never the page's own state. */
export interface PluginPackageRef {
  /** The package name. */
  readonly name: string
  /** The installed version, when the Host reports one. */
  readonly version?: string
  /** Whether the profile declares the package dependency. */
  readonly installed: boolean
  /** Readable package location; missing entries can retain a dependency declaration. */
  readonly availability: BundleInfo['availability']
  /** Whether the installation offers this package in Official. */
  readonly official: boolean
  /** Whether the bundle is switched on. */
  readonly enabled: boolean
  /** The rows the bundle declares. */
  readonly rows: readonly PluginRowRef[]
}

/** What a detail page is about: a bundle, one row of a bundle, or an official plugin listed by its `plugins.item` id. */
export type PluginsSubject =
  | { readonly kind: 'bundle'; readonly pkg: PluginPackageRef }
  | { readonly kind: 'row'; readonly pkg: PluginPackageRef; readonly row: PluginRowRef }
  | { readonly kind: 'item'; readonly id: string }

/** The owner props every detail contribution is rendered with. */
export interface PluginDetailProps {
  /** The subject of the open page; an entry renders null for a subject it has nothing for. */
  readonly subject: PluginsSubject
}

/** One user-requested bundle activation and navigation to its configuration page. */
export interface PluginActivationOwnerProps {
  readonly packageName: string
  /** Dismiss guidance for this activation. */
  readonly onDismiss: () => void
  /** Dismiss guidance and open this bundle's detail page. */
  readonly onOpenDetails: () => void
}

/** An exact version a tab asks the Plugins page to install, with the text the install dialog shows for it. */
export interface PluginTabInstall {
  /** The install spec, such as `name@version` or a pinned `git+https` URL. */
  readonly spec: string
  /** The registry to ask first for this install only; absent keeps the dialog's registry choice. */
  readonly registry?: string
  /** Display name of the plugin, already localized. */
  readonly title: string
  /** The version being installed. */
  readonly version: string
}

/** A newer Git version of an installed bundle that a tab asks the Plugins page to update to. */
export interface PluginTabUpdate {
  /** npm package name of the installed bundle. */
  readonly packageName: string
  /** The target version. */
  readonly version: string
  /** The Git spec that installs `version`, pinned to a full commit of the repository directory the bundle came from. */
  readonly spec: string
}

/** Owner props of a page tab another plugin contributes, such as Discover. */
export interface PluginTabProps {
  /**
   * Install an exact version the person already confirmed: the page's install dialog opens at its check and progress
   * screens, without the spec form, and names the plugin and version above the spec.
   * @param target - the spec, optional registry, and display text.
   */
  readonly install: (target: PluginTabInstall) => void
  /**
   * Open the page's update dialog at its confirmation for a bundle the Host lists with `update: 'git'`, from the
   * version the page lists; nothing opens before the page has listed the bundle or while another update runs. The
   * update removes the installed version, installs the target, and installs the removed version again when that fails.
   * @param target - the package, the target version, and its Git spec.
   */
  readonly update: (target: PluginTabUpdate) => void
  /**
   * Switch to the Installed tab and open a bundle's page, whose back button returns to the calling tab.
   * @param packageName - npm package name of the bundle.
   */
  readonly openPackage: (packageName: string) => void
  /** The key of the tab's own page that is open, as the tab passed it to `openPage`; `undefined` on the tab's main content. */
  readonly page: string | undefined
  /**
   * Open a page the tab draws itself: the Plugins page replaces its header and tabs with a crumb that names the tab,
   * keeps rendering the entry, and passes the key back as `page`. The page closes through the crumb or `closePage`,
   * when `openPackage` opens a bundle's page, and when the person leaves the Plugins page.
   * @param page - a key the tab chooses for the page.
   */
  readonly openPage: (page: string) => void
  /** Return to the tab's main content, as the crumb does. */
  readonly closePage: () => void
}

/** Add-plugin menu actions, independent of any selected bundle or Session. */
export interface PluginAddActionsProps {
  /** Close the add-plugin menu before starting the contributed action. */
  readonly onDismiss: () => void
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** Additional MenuItemButton rows after installation: 72px high, with a title and a description capped at two lines. */
    'plugins.add.actions': { kind: 'list'; scope: 'root'; owner: PluginAddActionsProps }
    /**
     * Tabs after the page's own Installed tab, such as Discover: `label` names the tab and `order` places it. The
     * page renders the selected entry under its header and tabs; the entry draws its own content and installs and
     * updates through the owner's `install` and `update`. While the entry has a page of its own open through the
     * owner's `openPage`, the page renders the entry under a crumb named by `label` instead.
     */
    'plugins.tab': { kind: 'list'; scope: 'root'; owner: PluginTabProps }
    /** Optional guidance after the user enables a bundle from the list, keyed by npm package name. */
    'plugins.bundle.activation': { kind: 'keyed'; scope: 'root'; owner: PluginActivationOwnerProps }
    /**
     * One official plugin the Plugins page lists in its Official group after
     * the official bundles: `label` is the card's title and `order` its place.
     * The page renders the entry as the card's one-liner (`view: 'summary'`)
     * and, once the card is opened, as the body of the plugin's own page
     * (`view: 'page'`). OCCUPIED by the official settings pages, one companion
     * package per host-plane namespace; a bundle's configuration belongs in
     * `plugins.bundle.config` or `plugins.row.config` instead.
     */
    'plugins.item': { kind: 'list'; scope: 'root'; owner: PluginConfigViewProps }
    /** Optional control shared by a built-in item's card and detail header, keyed by its registration id. */
    'plugins.item.control': { kind: 'keyed'; scope: 'root'; owner: {} }
    /**
     * A bundle's own configuration, keyed by the bundle's package name and
     * rendered on the bundle's page between its description and its rows
     * (`view: 'page'` only).
     */
    'plugins.bundle.config': { kind: 'keyed'; scope: 'root'; owner: PluginConfigViewProps }
    /**
     * The configuration of one row a bundle declares, keyed by
     * `<package name>#<row id>` with the row id as the bundle's patch declares
     * it: the row on the bundle's page gains a configure control that opens
     * the entry's page, headed by the plugin's display title and description.
     * An absent description falls back to the entry's `view: 'summary'`.
     */
    'plugins.row.config': { kind: 'keyed'; scope: 'root'; owner: PluginConfigViewProps }
    /**
     * Controls at the head of a detail page, before the page's own switch and
     * uninstall, rendered with the page's subject. An entry renders null for a
     * subject it has no control for.
     */
    'plugins.detail.actions': { kind: 'list'; scope: 'root'; owner: PluginDetailProps }
    /**
     * Tags beside a detail page's title, after the version, beta, and problem
     * tags the page draws itself, rendered with the page's subject.
     */
    'plugins.detail.badge': { kind: 'list'; scope: 'root'; owner: PluginDetailProps }
    /**
     * Sections under a detail page's own content: after the source on a bundle's
     * page, after the configuration on a row's or an official plugin's page.
     * An entry draws its own section chrome and renders null for a subject it
     * has nothing for.
     */
    'plugins.detail.section': { kind: 'list'; scope: 'root'; owner: PluginDetailProps }
  }
}

/** Reactive page values and commands supplied by the configuration page owner. */
export interface ConfigPageForm {
  /** Accepted Host values; refreshed by the page owner. */
  readonly state: ConfigFormSnapshot<Record<string, unknown>>
  /** Submit all field edits together with the revision the editor read. */
  readonly mutate: ConfigForm<Record<string, unknown>>['mutate']
}
