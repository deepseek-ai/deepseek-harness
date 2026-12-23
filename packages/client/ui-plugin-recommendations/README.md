---
description: "Show official plugin and connector recommendation cards after completed answers."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-plugin-recommendations

English | [中文](README.zh.md)

## Summary

Users see one plugin recommendation below the completed answer, with a framed icon to the left of the plugin's localized name and description. The card uses the conversation's spacing above it. The background, border, padding and title size match presented file cards. The description uses 10 px text. Longer content can increase the card height. The 40 px frame holds a 30 px icon, matching component rows in Plugins. Missing or unreadable icons use the default plugin artwork. When plugin details are available, the whole card body highlights on hover. Clicking anywhere in the body outside the action buttons opens the details in Plugins without enabling the plugin or changing the Session. Installed connector cards open plugin details even when Connectors is off. Before installation, the card highlights and opens a preview only while Connectors is active. An uninstalled connector offers Install and enable and lists any install scripts pnpm blocked for approval. An enabled connector's card offers Connect account beside the plugin details unless dismissed or failed. Decisions and the details link survive reconnecting. A failed enable attempt shows a transient toast. The retry button remains when revisiting the card. Version conflicts and installation guidance stay on the card.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The Web composition ([`dsh-web-app`](../../bundle/web-app/README.md)) mounts this package. This browser contribution has no configuration fields; it fills the shared [action card frame](../ui-action-cards/README.md) for `enable_official_plugin` cards.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin mounts its catalog-text Remote, then registers its body with the shared card frame, which places the card after its Turn and supplies the card, its recorded decision and card-bound actions. The body asks the Host for the plugin's current catalog text and selection, again after each action, and renders the Official plugin badge next to the plugin name, the details target, status, and the primary action. The details target is named View details with the plugin title, and the catalog description remains its accessible description. A lost lookup preserves the last known artwork, name, description and actions for the plugin lifetime. Offline actions show a toast without sending a request. Script approval still lists the packages. Version conflicts replace the description with a warning. An enabled connector can still open its account page unless dismissed or failed. Without cached details the card shows only its identity. Reconnecting refreshes the catalog without replaying user actions. An action outcome takes precedence over a follow-up lookup failure. A reload refusal during enablement shows a toast while the card rechecks the catalog for a few seconds. Not now is hidden during enablement and installation. A card that names no plugin shows the frame's fallback, which offers only Not now. An installed connector opens its bundle through `openBundle` regardless of the Connectors section. An uninstalled connector opens its official entry through `openSection` while Connectors is registered in `plugins.section.detail`, and otherwise shows the catalog text without a details target. An uninstalled connector’s primary action reads Install and enable; after a failed installation recorded blocked install scripts, the card lists them and the action reads Allow these scripts and retry. That permission text and the action use the Plugins page's words for allowing install scripts in every language, so one consent reads the same wherever it is asked. A failed installation's status names its own recovery instead of the management error, except for a version conflict. An enabled connector offers Connect account beside its details, unless the card was dismissed or its last attempt failed; Connect account opens the installed plugin’s page independently of the Connectors section. A recorded outcome stays as recorded even after its plugin leaves the catalog. While an action runs, both buttons stay disabled and the selected button reads Working or Installing. The plugin keeps returned catalog text by plugin name for its lifetime, so a revisited card renders it at once while its own lookup refreshes the selection; a lookup that finds a connector missing replaces the remembered text for that card. Until a plugin's first lookup returns, the card shows the proposed title, a placeholder description line and disabled actions, so its layout holds. The Remote, the body registration and its dictionaries share one plugin lifetime.

Users can choose Not now before enabling a plugin, installing a connector or allowing scripts. Dismissed recommendations keep their plugin details without a status label or primary action. The title row shows the plugin name and the blue Official plugin badge. The card omits the Enabled badge and activation source because the recorded action can fall out of sync with the plugin’s current selection or runtime state. Restart and recovery instructions remain visible when needed. The primary action sits beside the description or wraps below it on narrow cards. Script approval follows the warning and package list. [`api-remotes`](../../api/remotes/README.md) mounts the catalog-text Remote. The Plugins page provides `pluginNavigation` only while the current Peer may use it; the plugin registers its body for that time, and otherwise the [shared frame](../ui-action-cards/README.md) offers Not now alone.

- [Source](src/client/index.ts)
- [Tests](tests/)

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Recommendation service](../../extensions/plugin-recommendations/README.md) — eligibility, enabling and decisions.
- [Action card display](../ui-action-cards/README.md) — the frame and kind bodies.

<a id="model-experience"></a>
## Model Experience

Indirectly, through card actions: the shared Host card service adds a logged status notice to the next model request. The browser contribution adds no model tools or prompt content.

#### KV Cache effect

The card adds no model context. Its Enable, Install and enable, and Allow these scripts and retry actions can change subsequent tool declarations through the Host.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Only the first proposal in a Turn appears.
- Before a plugin's first lookup returns, the card reserves one description line; a longer description still extends the card when it arrives.
- Historical decisions do not track later changes made from the Plugins page.
- After an explicit refusal, Enable returns only when a later lookup, from Try again or after an action, gets the plugin's catalog text.
- A card whose plugin has left the catalog shows the proposed title instead of catalog text.
- Before installation, a connector's card shows the proposed title with a placeholder line until its first lookup returns.
- Connect account only opens the connector's page; the card does not show whether the account is connected.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
