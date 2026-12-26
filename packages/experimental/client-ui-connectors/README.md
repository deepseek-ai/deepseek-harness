---
description: "Enable the Connectors section of the Plugins workspace to list, install, and open the official connectors and manage custom MCP servers."
kind: "package-bundle"
---

# @deepseek-ai/dsh-client-ui-connectors

English | [中文](README.zh.md)

## Summary

Enable Connectors to add a Connectors section to the Installed Plugins workspace on Web or Desktop. It lists custom MCP servers and official connectors, previews and installs missing connectors, toggles installed ones, and opens their detail panes to connect accounts. Use the section's `+` button and server rows to add, edit, test, remove, or import custom MCP servers from other coding tools, and view OAuth accounts. Custom servers are profile MCP rows and keep running while the bundle is off. Shipped profiles disable this bundle by default under Experimental plugins.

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

The custom MCP editor shares the built-in settings' 960px maximum width and centers horizontally within the workspace detail column. Compact views retain the workspace side insets; creation and import dialogs keep their own layout.

Open **Plugins** and switch on **Connectors** under **Experimental plugins**. Alternatively, add `@deepseek-ai/dsh-client-ui-connectors` to `dsh.profile.bundles` in the target [profile](../../boot/app-boot/README.md#profiles)'s `package.json`. The Connectors section then appears in the Installed sidebar between Built-in and Experimental; switching the bundle off removes the section and restores installed official connectors to the Installed group.

Each row shows the connector's brand icon, title, and description in the interface language. Selecting an official connector the profile does not hold opens its detail view in the workspace, showing the connector's icon, title, **Not installed**, description, 16:9 feature preview, **Install**, without a version information section or divider. **Install** uses the shared primary button with a package-add icon and the same 36px height as the detail activation control (44px for coarse pointers), and opens the Plugins install dialog at its check screen with the connector's package at the running DSH version; the dialog offers **Enable now** once the installation finishes. A build that carries no DSH version shows no Install. An installed connector shows a switch that is on while the connector is enabled and opens its standard package detail page in the workspace. Installed connectors keep running whether or not this bundle is enabled.

The custom servers section appears below the official connectors when the profile runs the [MCP manager](../../mcp/mcp-manager/README.md), the [configuration editor](../../boot/config-editor/README.md), the [plugin manager](../../boot/plugin-manager/README.md), and a credentials provider. It lists every MCP server row of the profile's composition, whether the profile patch or another layer, such as a bundle, adds the row, and whether the row is switched on or off. A server that a connector registers has no row and is not listed. Each row shows the default plugin icon, the server's name, URL or command, and switch. A server that is on and uses OAuth also shows its account status, and a server that is switched on but did not start shows the reason. A row the form cannot read shows **Unrecognized entry** and can be neither opened nor switched: its config has no `serverName`, names a transport other than `stdio` and `streamable-http`, or holds a `!!js` expression.

**Add MCP server** (`+`) sits on the **Connectors** section heading row and opens a menu with **Add MCP server** and **Import MCP servers**. Both actions open dialogs and keep the selected detail and its draft mounted. Saving a new server closes its dialog and selects its editor in the detail pane. Closing a completed import selects the first successfully imported server; partial results stay visible until dismissed. Selecting an existing or imported custom server row opens that server's form in the detail pane. The page edits a remote server, with its URL, no authentication, a bearer token, or OAuth with an optional client ID and scope, and extra headers; or a local command, with one row per argument, environment variables, and an optional working directory. A new server becomes the row `mcp-server-<name>` of the profile patch, switched on, and its name is fixed from then on. Saving an existing server replaces the fields the form edits and keeps the row's other fields; an OAuth server also keeps the `oauth` fields other than the client ID and scope, among them the credential key of its grant. When the row names no credential key, the save writes `mcp-client/<name>`. A bearer token and every header or environment row marked as secret are stored with the credentials service and written as `${credential:MCP_<NAME>_<FIELD>}` references, so the row never holds the value.

A local command runs on this computer with the person's permissions, outside the sandbox, so the tab asks for confirmation before one starts: when a local command is saved, unless its server is switched off; when a local command's switch is turned on; and once in the import dialog for the local commands picked there. A save must leave a server that is switched on running: when its row does not start with the saved config, the Host restores the profile patch and reports the reason. A server that is switched off is saved without being started, so anything the MCP manager refuses in it shows when the server is switched on. A server that does not start after its switch is turned on stays switched on and shows the reason on its row and its page.

A saved server's page shows its account section, with **Connect**, **Sign out**, and **Retry**, while the server is on and uses OAuth. **Test connection** appears while the server is on; it runs the manager's probe of the saved row, so it waits until the form has no changes, and shows the tool count or the failure. After a successful save the form shows the saved entry, so it has no changes and no longer holds the secret values that were entered. When the server of an open page is removed elsewhere, or its row becomes one the form cannot read, a notice replaces the form and its unsaved changes, and the crumb returns to the tab's lists.

**Delete** on the page removes a row the profile patch adds, together with the server's OAuth grant and the secrets stored for it. A row another layer adds can be edited or switched off but not removed. An edit that drops OAuth removes the grant first, and every saved edit deletes the secrets the row no longer references. Neither a removal nor an edit deletes a secret another row still references, whether that row is on or off. The Host runs each save, removal, and switch as one operation that stops at the first refused step.

**Import MCP servers** opens a dialog that lists, by name, the MCP servers of five files: the user-level `config.toml` of Codex, in the directory `CODEX_HOME` names or in `~/.codex`; the `.claude.json` of Claude Code, in the directory `CLAUDE_CONFIG_DIR` names or in the home directory; the user-level `mcp.json` of Kimi Code, in the directory `KIMI_CODE_HOME` names or in `~/.kimi-code`; the user-level `config.json` of ZCode, in `~/.zcode/cli`; and the user-level `mcp_config.json` of Antigravity, in `~/.gemini/config`. The buttons **Codex**, **Claude Code**, **Kimi Code**, **ZCode**, and **Antigravity** share one track and show the list of one file at a time: a thumb slides to the pressed button, and the buttons keep one line, which scrolls sideways where the dialog is too narrow for them. The dialog opens on the first file whose list holds a server. The Claude Code list shows the user-scope servers, then the local-scope servers of each project under the name of the project's folder. A server that a custom server of the same name already holds, with the same URL or the same command, arguments, and working directory, is not listed. In a list's place, the dialog says that the file is missing or cannot be read or parsed, with the file's path, that it holds no server, or that its servers are all imported. A server that cannot be imported is listed and takes no pick. A tag beside a name marks such a server, naming the conflict when an existing server holds its name, a server its source has switched off, and a server that shares its name with another in any of the lists, and shows the reason on hover, on focus, or at a press. The lists open with all other servers picked, except the local-scope servers and the servers their source has switched off. Of servers whose names are equal, or differ only in case, `-`, or `_`, at most one is picked: the lists open with the first of them that qualifies, and picking another drops it.

Beside its **Import** button, the dialog shows how many servers are picked in all the lists together. The button writes the picked servers of every list, each as the form saves a new server that has only a name and a URL, or only a name and a command: as a row of the profile patch that is switched on, even when its source has it switched off. A remote server is written with its URL, without headers and without authentication, and a command with its arguments, without environment variables; a line under the dialog's title says so. Headers, a token, OAuth, and environment variables are set afterward on the server's page. A Claude Code local-scope command runs in its project directory. While a local command is picked, the button opens a confirmation that names the picked commands, and the import starts after the acknowledgement there that the commands run with the person's permissions, outside the sandbox.

The dialog closes once every picked server is imported, and the section lists the new servers. Otherwise the dialog lists what became of each picked server: imported; not imported, because the entry or the tab's servers changed after the dialog read them; or not finished, with the reason of the refused write, which leaves no row. When every picked server is left out because of such a change, the dialog reads the files again and shows the new lists.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The bundle patch inserts this package's own row. The Host entry provides the `connectors` service, and the browser entry registers the `connectors` section into `ctx.pluginSections` and its detail renderer into `plugins.section.detail`. `ConnectorsController` reads only the official connector bundles in one `pluginManager.listBundles({ names })` call when mounted and refreshes them on `plugin-manager/changed` and `connection/reset`; only the latest read publishes. Installed official connectors are claimed through `ownedPackages` so the workspace renders their standard package detail and switch without duplicating them under Installed; uninstalled official connectors render their detail view with their feature preview and **Install**, which calls the owner's `install` with `<package>@<DSH_CLIENT_VERSION>`. Each connector's brand icon is a copy of the `icon.svg` its bundle declares, and its two feature previews are copies of the bundle's `docs/preview.svg` and `docs/preview.zh.svg`, under `src/client/assets/`; `connector-assets.client.spec.ts` compares the bytes. The detail view shows the Chinese preview in the Chinese interface and the English one in every other language, as each bundle's locale files choose its detail document. The connector list and each connector's title, description, icon, and previews live in this package, so the section shows connectors the profile does not hold without reading their packages.

The browser entry mounts the generated `connectors` Remote. Once `remote:connectors` and `remote:mcpManager` exist, it registers `CustomServersSection` into `connectors.custom`, and registers `AddServerDialog`, `ImportServersOverlay`, `StdioEnableConfirmation`, and `CustomServersFailureToast` independently in `shell.overlay`. `ConnectorDetail` maps `entryId` (`server:<row id>`) into `CustomServersView` and forwards `clearSelection` so deleting a server clears the detail selection while `CustomServersFailureToast` continues reporting any Host conflict or refusal after the editor unmounts (and for sidebar switches toggled while no custom server editor is open). `CustomServersController` opens the Remote's `watchServers` stream when mounted and sends each change as one call that names the revision of the list it was made on: `saveServer(draft, revision, id?)`, `removeServer(id, revision)`, or `setServerEnabled(id, enabled, revision)`. A stream that fails stays closed until **Retry**. `AddServerDialog` and `ImportServersOverlay` do not select or replace a workspace entry while open. The creation dialog uses the same `ServerDetail` form as the existing editor with separate control ids, shows failures inline while open, and selects the saved server through `pluginNavigation.openSection()`.

The Host service reads the rows from [`ctx.configEditor.configuration()`](../../boot/config-editor/README.md): every row whose module is `@deepseek-ai/dsh-mcp-manager/server`, with whether it is switched off, whether it runs or why it does not, whether the profile patch adds it, and its config as written when the form can read it. `watchServers` sends the list at subscription and again after each `app-boot/config-reload`, each `plugin-manager/changed`, and each change made through the service. The list's revision is a digest of the rows' ids, configs, and switches, and of which rows the profile patch adds. While the configuration editor, the plugin manager, credentials, or the MCP manager is absent, the service answers `{ available: false }` and the section renders nothing.

The Host service runs one change at a time. It refuses a stale revision with `connectors/conflict`, which the section reports before it reopens the stream, and answers the first refused step with `connectors/refused`. A save validates the draft with the form's own rules and with the row plugin's `Config`, removes a dropped OAuth grant, writes the row with the editor's `insert()` or `editRow()`, stores the secrets, and deletes the secrets the row stopped using. A refused write stores nothing, and the manager connects the written row again once a secret it references is stored. A removal removes the grant, calls the editor's `remove()`, and deletes the server's secrets. A switch calls `pluginManager.setPluginEnabled`, which writes it to the profile patch, and any answer other than `applied` is a refusal. The grant of a server that is on is removed with `mcpManager.signOut`. For a server that is off or did not start, the service deletes the record its `oauth.credentialKey` names from credentials, unless another server row names the same record or the name of a server the manager holds forms its key: a connector's server keeps its grant under `mcp-client/<name>`.

While the MCP account service and the configuration editor run, the Host service registers each OAuth server row that is on with `ctx.mcpAccounts` under the key `mcp:<name>`, with copy that names the server, and follows the same changes as the stream. Each such row renders the `connector.account` Factory of [`ui-connector-account`](../../client/ui-connector-account/README.md) in its `status` presentation, and its page renders the `section` presentation. Server names that differ only in case, `-`, or `_` would share a credential reference and are refused, as are header or environment names of one server that map to one reference. A save is also refused when two of its secret rows would store their values under one reference, when another row uses one of its own `MCP_<NAME>_` references, when its draft keeps a stored secret under a reference the saved row does not use, or when a header or environment row is named `__jsExpr`, which the Loader would evaluate as a `!!js` expression.

`scanImports()` answers one `ImportSource` per file, in the order Codex, Claude Code, Kimi Code, ZCode, Antigravity: `missing`, `unreadable` for a file-system failure or for text that does not parse, or `read` with one `ImportItem` per server entry that no row already holds, and the number of the others in `held`. The Host takes `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, and `KIMI_CODE_HOME` from the `process` layer of the [launch environment](../../util/launch-environment/README.md), so a `.env` file does not relocate the files. ZCode and Antigravity have no such variable: the Host takes the home directory for their files from `HOME`, or else `USERPROFILE`, of the same layer, which is how the ZCode desktop application finds it. Each tool has an adapter, an `ImportAdapter` of `src/import/adapter.ts`, which locates the tool's file and reads its entries by the tool's field rules: `src/import/codex.ts` reads the TOML with `smol-toml`, and `src/import/claude-code.ts`, `src/import/kimi-code.ts`, `src/import/zcode.ts`, and `src/import/antigravity.ts` read the JSON; an empty Antigravity file holds no server. Of an entry an adapter returns the name, the URL or the command with its arguments and working directory, and whether its source has it switched off, or the reason the entry yields none of these; it reads no header, environment variable, token, or OAuth setting. `src/import/index.ts` lists the adapters, reads each file through its adapter, and turns every server an adapter returns into the draft the form would save, or into the reason it cannot, so an adapter holds none of the form's rules. A further tool takes a value of `ImportSourceKind`, an adapter in that list, and its name under `import.source.<kind>` in the dictionary. The Host then leaves out a draft that a row the form can edit already holds: the row has the draft's name, or one with the same credential reference prefix, and the same transport with the same URL, or the same command, arguments, and working directory. The row's headers, environment variables, authentication, and switch do not count, since they are set after an import. The Host blocks any other draft whose name a row or one of the manager's servers holds, and a local-scope command whose project directory is gone. An item's id names its source, project, and server name. Its digest covers the entry as read and the reason it is blocked, under a random key of the service instance. An item carries the command line of a local command that can be imported, which the confirmation names; a URL does not leave the Host.

`importServers(picks)` takes the `ImportPick` of each picked item, its id and digest, and answers one `ImportResult` per pick, in the order of the picks. Inside one of the service's serialized changes, it reads the files and the rows again, skips a pick whose digest differs or whose name a row now holds, and writes the others in turn as a save of a new server; an item the write refuses does not stop the rest. The digests of a preview that an earlier service instance answered all differ, so such a preview imports nothing and the dialog reads again. `ImportServersController` calls `scanImports()` when the dialog opens and drops the answer of a scan the dialog no longer waits for. It ignores a close while an import runs, because the Host cannot stop one, closes the dialog when every pick was imported, and scans again when every pick was skipped. The stream sends the list after the import's change, so the section shows the new rows.

- [Bundle patch](cordis.patch.yml)
- [Host source](src/index.ts)
- [Browser source](src/client/index.ts)
- [Tests](tests/)

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Plugins page](../../client/ui-plugin-manager/README.md) — page tabs and the install dialog.
- [MCP manager](../../mcp/mcp-manager/README.md) — the server rows the custom section writes and the probe it runs.
- [Configuration editor](../../boot/config-editor/README.md) — the row operations that write the profile patch.
- [Plugin manager](../../boot/plugin-manager/README.md) — the switch of a row and how a profile applies it.
- [MCP accounts](../../mcp/mcp-account/README.md) — the account of a server that authorizes with OAuth.
- [Connector account surfaces](../../client/ui-connector-account/README.md) — the Factory that shows an account's section or status.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the connector bundles its Install adds, the ones its switches enable or disable, and the custom MCP servers it saves or imports: each connector owns its model-facing contributions, each enabled custom server contributes its tools through the MCP manager, and the tab adds no tools or prompt content.

#### KV Cache effect

The tab adds no model context. Installing a connector, or switching it on or off, changes later requests as that connector documents. Adding, importing, switching, or removing a custom server changes the tools of later requests as the manager documents.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The list names only connectors that DSH releases; a new connector adds its package name, copy, icon, and previews here. A row's title and description are this package's copy and must follow the connector's own display title; no check compares the two.
- Rows show no account connection state; the connector's page shows it. The account guidance a connector offers after **Enable now** appears on the Installed tab.
- Switching a connector on from the tab shows no account guidance, and a change that waits for a restart shows no restart notice; the switch on the connector's Installed card shows both. The tab's switch sends no `plugin_toggle` analytics event.
- Installing needs the connector package published at the running DSH version; a development build installs connectors with `dsh plugin add` instead.
- The page of a connector the profile does not hold shows the connector's feature preview; any other content of the connector's detail document appears on the connector's page after installation. The 14 preview copies add about 1.9 MB to this package, which every DSH installation carries, and each further connector adds about 0.3 MB.
- A custom server cannot share its name with a server that a loaded connector registers, because the manager refuses the second registration of a name: a save under that name is refused, and when such a connector loads beside an existing custom server, whichever of the two registers second does not start. Both would keep their OAuth grant under `mcp-client/<name>`.
- The section shows a row's config as written, so a secret that a composition file holds as a plain value, instead of a credential reference, appears in the form.
- A row whose config a home patch or a command-line overlay overrides cannot be saved, and a switch that such a layer decides does not change.
- In a profile without hot reload, a switch is saved to the profile patch and takes effect at the next start; the tab reports that and keeps showing the running state.
- A server's page keeps the values it opened with: when the row changes elsewhere while the page is open, a save replaces the fields the form edits with the page's values.
- When a change made outside the tab, such as a hand edit of the profile patch, introduces a row that does not start, the Host applies the change but sends no list, because `app-boot/config-reload` follows only a reload that introduces no failed row. An open tab shows the change with its next list.
- An OAuth server whose row names no credential key needs a name of lowercase letters, digits, and `-` that starts with a letter, because the name then forms the credential key of its grant.
- A local command runs on the Host with the person's permissions, outside the sandbox.
- The import reads the five files and nothing else: not a repository's `.mcp.json`, `.codex/config.toml`, `.kimi-code/mcp.json`, `.zcode/config.json`, or `.agents/mcp_config.json`, not the `mcp_config.json` of an Antigravity plugin, not the `~/.agents/mcp.json` that the ZCode desktop application reads while `config.json` holds no server, and not any other place a tool takes servers from.
- The import copies a server's name and its URL, or its command with its arguments. It copies no header, token, OAuth setting, or environment variable, and reads no sign-in of any tool. A server that needs one of them works after it is set on the server's page, and the tab's list does not show that a server without OAuth fails to connect.
- A Claude Code local-scope server applies to one project there. Imported, it is a row of the profile and serves every session.
- A secret written into a command argument or a URL is copied into the profile patch as written, and the confirmation shows each picked command in full.
- These servers cannot be imported: a Claude Code server of a `type` other than `stdio`, `http`, or `streamable-http`, such as `sse` or `ws`; a Kimi Code server of a `transport` other than `stdio` or `http`, such as `sse`; a ZCode server of a `type` other than `stdio`, `http`, `remote`, or `streamableHttp`, such as `sse`; a Codex or Kimi Code entry with an `environment_id` other than `local`; a Kimi Code entry with an `executor` other than `local`; the `node_repl` and `computer-use` entries that run tools inside the Codex application; and a server whose name a server row holds with another URL or command, or one of the manager's servers holds. A repeated import adds only the servers that are new.
- An entry is also refused when the row cannot keep one of its values: a `${…}` expression in the command, an argument, the working directory, or the URL, which covers the `${NAME}` that Claude Code expands from its environment; or a name the server form refuses, which is one longer than 32 characters or with a character other than a letter, a digit, `-`, or `_`.
- The import drops every other field of an entry, among them the timeouts, the tool allow and deny lists of Codex and Kimi Code, and Codex's approval settings.
- `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `KIMI_CODE_HOME`, and `HOME` are read as the Host process inherited them. A variable exported only in the terminal that runs the tool does not reach a Host started elsewhere, which then reads the default locations.
- DSH does not set `CLAUDE_PROJECT_DIR`, which Claude Code sets for the servers it starts.
- An imported command that names no working directory runs in the Host's working directory, which need not be the directory its tool started it in, so a relative path in it can stop resolving.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
