/**
 * Plugins contribute configuration forms, detail content and tabs through ctx.slots with type-only
 * imports. The page owns navigation and install dialogs. Contributions decide whether they apply to the
 * open subject.
 * @see [Configuration slots](../../README.md#configuration-slots)
 */

import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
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

/** Header action rendered on the right of a contributed Installed workspace section. */
export type PluginSectionAction =
  | {
    /** Stable identifier of the action within its section. */
    readonly id: string
    /** Localized accessible label and tooltip text. */
    readonly label: string
    /** Section entry selected by a direct action. */
    readonly entryId: string
    readonly items?: undefined
  }
  | {
    /** Stable identifier of the action within its section. */
    readonly id: string
    /** Localized accessible label and tooltip text. */
    readonly label: string
    /** Menu choices; opening this menu keeps the current section entry selected. */
    readonly items: readonly {
      readonly id: string
      readonly label: string
      readonly onSelect: () => void
    }[]
  }

/** Enablement state and action for a plugin entry. */
export interface PluginSectionToggle {
  readonly checked: boolean
  readonly disabled?: boolean
  readonly label: string
  readonly onChange: (enabled: boolean) => void
}

/** One sidebar entry in a contributed Installed workspace section. */
export interface PluginSectionEntry {
  /** Entry identifier unique within its section. */
  readonly id: string
  /** Localized display label shown in the sidebar and matched by sidebar search. */
  readonly label: string
  /** Optional npm package name; when installed, selecting opens the bundle page and uses the bundle's switch. */
  readonly packageName?: string
  /** Visual enablement state; false dims the row label. */
  readonly enabled?: boolean
  /** Optional icon asset URL. */
  readonly iconSrc?: string
  /** Optional quick switch for entries not backed by an installed bundle. */
  readonly toggle?: PluginSectionToggle
}

/** Snapshot published by a contributed Installed workspace section. */
export interface PluginSectionSnapshot {
  /** Localized section heading. */
  readonly label: string
  /** Sidebar entries in display order. */
  readonly entries: readonly PluginSectionEntry[]
  /** Optional `+` header action on the right of the section heading. */
  readonly action?: PluginSectionAction
  /** Package names claimed by this section and omitted from the top Installed group while registered. */
  readonly ownedPackages?: readonly string[]
  /** Maximum rows shown while collapsed; enabled and selected entries stay visible. */
  readonly initiallyVisibleCount?: number
}

/** Registration submitted to `ctx.pluginSections`. */
export interface PluginSectionRegistration {
  /** Unique section identifier, matching its `plugins.section.detail` slot key. */
  readonly id: string
  /** Display order among contributed sections (ascending, default `0`). */
  readonly order?: number
  /** Reactive section snapshot; subscribed only while the Plugins page is mounted. */
  readonly source: HostObservable<PluginSectionSnapshot>
}

/** One primary action button rendered in a `plugins.detail.shell` hero. */
export interface PluginDetailShellAction {
  /** Localized button label. */
  readonly label: string
  /** Optional accessible label when it adds context beyond `label`. */
  readonly ariaLabel?: string
  /** Optional leading icon kind. */
  readonly icon?: 'install'
  /** Invoked when the user activates the action. */
  readonly onClick: () => void
}

/** One fact entry rendered in a `plugins.detail.shell` information block. */
export interface PluginDetailShellFact {
  /** Localized fact label (`<dt>`). */
  readonly label: string
  /** Fact value (`<dd>`). */
  readonly value: string
  /** Render the value in monospace `<code>`. */
  readonly mono?: boolean
  /** Mark the value with `data-plugin-name` for package-name selectors. */
  readonly packageName?: boolean
}

/** Pure data-and-callbacks input for the `plugins.detail.shell` Factory. */
export interface PluginDetailShellProps {
  /** Optional icon asset URL; falls back to the default plugin artwork when omitted or unreadable. */
  readonly iconSrc?: string | undefined
  /** Localized heading title. */
  readonly title: string
  /** Optional status tag rendered beside the heading title. */
  readonly statusTag?: string | undefined
  /** Optional localized description paragraph. */
  readonly description?: string | undefined
  /** Optional inline alert banner rendered above the hero. */
  readonly notice?: {
    readonly message: string
    readonly actionLabel?: string | undefined
    readonly retryBusy?: boolean
    readonly retryFailed?: boolean
    readonly onAction?: (() => void) | undefined
  } | undefined
  /** Optional primary action rendered in the hero's action row. */
  readonly primaryAction?: PluginDetailShellAction | undefined
  /** Optional 16:9 feature preview shown beside the hero identity. */
  readonly preview?: {
    readonly src: string
    readonly alt?: string | undefined
  } | undefined
  /** Optional right-aligned facts block rendered below the hero divider. */
  readonly facts?: {
    readonly title: string
    readonly items: readonly PluginDetailShellFact[]
  } | undefined
}

/** Owner props of a contributed workspace section's detail renderer (`plugins.section.detail`). */
export interface PluginSectionDetailProps {
  /** Active entry id within this section (an entry's `id` or the header action's `entryId`). */
  readonly entryId: string
  /** Install an exact version through the Plugins page's install dialog. */
  readonly install: (target: PluginTabInstall) => void
  /** Open an installed bundle's detail page. */
  readonly openPackage: (packageName: string) => void
  /** Select another entry within this section. */
  readonly selectEntry: (entryId: string) => void
  /** Clear the current detail selection to the workspace empty state. */
  readonly clearSelection: () => void
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotFactoryMap {
    /** Shared 16:9 feature image for the plugin detail header. */
    'plugins.detail.preview': {
      scope: 'root'
      locale: 'pluginManager'
      props: { readonly image: { readonly src: string; readonly alt: string }; readonly title: string }
    }
    /** Enable or disable a plugin from its detail header. */
    'plugins.detail.toggle': {
      scope: 'root'
      locale: 'pluginManager'
      props: PluginSectionToggle & {
        readonly busy: boolean
        readonly primary: boolean
        readonly title?: string | undefined
      }
    }
    /**
     * Reusable unified detail shell (hero identity, optional 16:9 feature preview, and optional facts block)
     * shared by plugin detail views contributed through `plugins.section.detail`.
     */
    'plugins.detail.shell': { scope: 'root'; locale: 'pluginManager'; props: PluginDetailShellProps }
  }
  interface SlotMap {
    /** Additional MenuItemButton rows after installation: 72px high, with a title and a description capped at two lines. */
    'plugins.add.actions': { kind: 'list'; scope: 'root'; owner: PluginAddActionsProps }
    /**
     * Detail view for an entry of a workspace section registered via `ctx.pluginSections`, keyed by the section id.
     * Rendered in the Installed workspace's detail pane when an entry without an installed bundle (or the section's
     * header action) is active.
     */
    'plugins.section.detail': { kind: 'keyed'; scope: 'root'; owner: PluginSectionDetailProps }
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
    /** Optional feature preview beside the built-in item's identity, keyed by registration id. */
    'plugins.item.preview': { kind: 'keyed'; scope: 'root'; owner: {} }
    /** Optional control shared by a built-in item's card and detail header, keyed by its registration id. */
    'plugins.item.control': { kind: 'keyed'; scope: 'root'; owner: { view: 'sidebar' | 'detail' } }
    /**
     * A bundle's own configuration, keyed by the bundle's package name and
     * rendered on the bundle's page between its description and its rows
     * (`view: 'page'` only).
     */
    'plugins.bundle.config': { kind: 'keyed'; scope: 'root'; owner: PluginConfigViewProps }
    /**
     * Additional settings for a bundle, after its own configuration and before
     * its component rows. Entries receive the bundle subject and render null
     * when they have no settings for it.
     */
    'plugins.bundle.settings': { kind: 'list'; scope: 'root'; owner: PluginDetailProps }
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
