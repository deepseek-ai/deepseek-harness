---
description: "Enable the Connectors tab of the Plugins page to list, install, and open the official connectors and manage custom MCP servers."
kind: "package-bundle"
---

# @deepseek-ai/dsh-client-ui-connectors

English | [中文](README.zh.md)

## Summary

Enable Connectors to add a Connectors tab beside Installed on the Web or Desktop Plugins page. The tab lists the official connectors, installs a missing one, switches an installed one on or off, and opens its page, where its account is connected. Below them, it lists, adds, edits, tests, and removes custom MCP servers, imports servers from Codex and Claude Code, and shows an OAuth server's account. Custom servers are the profile's MCP server rows and keep running while the bundle is off. Shipped profiles leave the bundle disabled, and the Plugins page lists it under Experimental plugins.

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

Open **Plugins** and switch on **Connectors** under **Experimental plugins**. Alternatively, add `@deepseek-ai/dsh-client-ui-connectors` to `dsh.profile.bundles` in the target [profile](../../boot/app-boot/README.md#profiles)'s `package.json`. The Connectors tab then appears beside Installed; switching the bundle off removes the tab.

Each row shows the connector's brand icon, title, and description in the interface language. A connector the profile does not hold shows **Install**, which opens the Plugins install dialog at its check screen with the connector's package at the running DSH version; the dialog offers **Enable now** once the installation finishes. A build that carries no DSH version shows no Install. An installed connector shows a switch that is on while the connector is enabled; the switch enables or disables the connector, as the switch on its Installed card does. The rest of the row opens the connector's page, and that page's Back button returns to the tab. When the Host does not apply a change, a line under the heading names the connector, and the switch shows the state the Host reports. Installed connectors keep their cards and switches on the Installed tab and run whether or not this bundle is enabled.

The custom servers section appears below the official connectors when the profile runs the [MCP manager](../../mcp/mcp-manager/README.md), the [configuration editor](../../boot/config-editor/README.md), the [plugin manager](../../boot/plugin-manager/README.md), and a credentials provider. It lists every MCP server row of the profile's composition, whether the profile patch or another layer, such as a bundle, adds the row, and whether the row is switched on or off. A server that a connector registers has no row and is not listed. Each row shows the default plugin icon, the server's name, URL or command, and switch. A server that is on and uses OAuth also shows its account status, and a server that is switched on but did not start shows the reason. A row the form cannot read shows **Unrecognized entry** and can be neither opened nor switched: its config has no `serverName`, names a transport other than `stdio` and `streamable-http`, or holds a `!!js` expression.

**Import MCP servers** and **Add MCP server** appear with the section, at the end of the **Official connectors** heading's row at the top of the tab. **Add MCP server** and a row's **Settings** open the server's page, which replaces the Plugins page's title and tabs along with the tab's lists; the **Connectors** crumb above it returns to the lists without saving. The page edits a remote server, with its URL, no authentication, a bearer token, or OAuth with an optional client ID and scope, and extra headers; or a local command, with one row per argument, environment variables, and an optional working directory. A new server becomes the row `mcp-server-<name>` of the profile patch, switched on, and its name is fixed from then on. Saving an existing server replaces the fields the form edits and keeps the row's other fields; an OAuth server also keeps the `oauth` fields other than the client ID and scope, among them the credential key of its grant. When the row names no credential key, the save writes `mcp-client/<name>`. A bearer token and every header or environment row marked as secret are stored with the credentials service and written as `${credential:MCP_<NAME>_<FIELD>}` references, so the row never holds the value.

A local command runs on this computer with the person's permissions, outside the sandbox, so the tab asks for confirmation before one starts: when a local command is saved, unless its server is switched off; when a local command's switch is turned on; and once in the import dialog for the local commands picked there. A save must leave a server that is switched on running: when its row does not start with the saved config, the Host restores the profile patch and reports the reason. A server that is switched off is saved without being started, so anything the MCP manager refuses in it shows when the server is switched on. A server that does not start after its switch is turned on stays switched on and shows the reason on its row and its page.

A saved server's page shows its account section, with **Connect**, **Sign out**, and **Retry**, while the server is on and uses OAuth. **Test connection** appears while the server is on; it runs the manager's probe of the saved row, so it waits until the form has no changes, and shows the tool count or the failure. When the server of an open page is removed elsewhere, or its row becomes one the form cannot read, a notice replaces the form and its unsaved changes, and the crumb returns to the tab's lists.

**Delete** on the page removes a row the profile patch adds, together with the server's OAuth grant and the secrets stored for it. A row another layer adds can be edited or switched off but not removed. An edit that drops OAuth removes the grant first, and every saved edit deletes the secrets the row no longer references. Neither a removal nor an edit deletes a secret another row still references, whether that row is on or off. The Host runs each save, removal, and switch as one operation that stops at the first refused step.

**Import MCP servers** opens a dialog that lists the MCP servers of two files: the user-level `config.toml` of Codex, in the directory `CODEX_HOME` names or in `~/.codex`, and the `.claude.json` of Claude Code, in the directory `CLAUDE_CONFIG_DIR` names or in the home directory. The dialog shows each file's path and says when a file is missing, cannot be read or parsed, or holds no server. It lists the servers under Codex, Claude Code's user scope, and Claude Code's local scope, where each project directory heads its own servers. Each server shows its name, its URL or command, and the names of its headers or environment variables; the values stay on the Host. A server that cannot be imported shows the reason and cannot be picked. The list opens with all other servers picked, except the local-scope servers and the servers their source has switched off. Of servers whose names are equal, or differ only in case, `-`, or `_`, at most one is picked: the list opens with the first of them that qualifies, and picking another drops it.

The dialog's **Import** button writes each picked server as the form saves a new one: as a row of the profile patch that is switched on, even when its source has it switched off. Literal header values, a literal bearer token, and the literal values of environment variables whose names contain `KEY`, `PASSWORD`, `SECRET`, or `TOKEN`, in any letter case, are stored with the credentials service. A value the source tool reads from an environment variable is written as the credential reference of that variable's name, which the [credentials service](../../credentials/credentials-local/README.md) resolves from a stored value or from the environment DSH started in: Codex's `bearer_token_env_var`, `env_http_headers`, and the `env_vars` names that contain one of those four words, and Claude Code's `${NAME}`. The dialog names each such reference that has no value yet, and says whether the server's page takes the value or the environment DSH starts in has to set the variable. The import keeps the timeouts an entry names, and its OAuth client ID and scopes unless the entry carries an `Authorization` header. A Claude Code local-scope command runs in its project directory. While a local command is picked, the button waits for the acknowledgement that the picked commands run with the person's permissions, outside the sandbox.

A remote server whose entry names no authentication, which means no `Authorization` header, OAuth client ID, or OAuth scope, is connected once after the picked servers are written, unless a reference it reads has no value. When it answers that authorization is required, the import switches its row to OAuth, and its page then offers **Connect**. Any other answer, or none, leaves the row as written. The dialog then lists what became of each picked server: imported; imported and waiting for its account; imported, with the references that still have no value; imported, while the one connection did not show whether authorization is required; imported, while the server requires authorization and its row could not be switched to OAuth, which its page can do; not imported, because the entry or the tab's servers changed after the dialog read them; or not finished, with the reason. When every picked server is left out because of such a change, the dialog reads the files again and shows the new list. An import that is not finished stopped at its first refused step: a refused write leaves no row, and a secret the credentials service refuses to store leaves the written row without that value.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The bundle patch inserts this package's own row. The Host entry provides the `connectors` service, and the browser entry registers the tab into `plugins.tab`. `ConnectorsController` reads only the official connector bundles in one `pluginManager.listBundles({ names })` call when the tab first renders and refreshes them on `plugin-manager/changed` and `connection/reset`; only the latest read publishes. An installed connector's switch calls `pluginManager.setBundleEnabled` and stays disabled through the read that follows the write; a refused answer or a `failed` application names the connector in the failure line until another switch starts. **Install** calls the owner's `install` with the spec `<package>@<DSH_CLIENT_VERSION>`, and an installed connector's name button, stretched over its row, calls `openPackage`. Each connector's brand icon is a copy of the `icon.svg` its bundle declares, under `src/client/assets/`. The connector list and each connector's title, description, and icon live in this package, so the tab shows connectors the profile does not hold.

The browser entry mounts the generated `connectors` Remote. Once `remote.connectors` and `remote.mcpManager` exist, it registers the custom servers section into the tab's `connectors.custom` child slot, and **Import MCP servers** and **Add MCP server**, in that order, into the tab's `connectors.actions` child slot. The section and **Add MCP server** read one `CustomServersController`. **Import MCP servers** has its own `ImportServersController` and reads the other's state only to render nothing while the profile cannot keep custom servers. The tab renders `connectors.actions`, a list slot, at the end of its first heading's row while it shows its lists. The section's view is the list, a new server's form, or one server's page. The form and a server's page are pages of the tab's own on the Plugins page: the tab opens them with the owner's `openPage`, under the key `new` or `server:<row id>`, returns to the list with `closePage`, and derives the view from the `page` key it receives. The Plugins page therefore draws the crumb, which stays even if the section leaves, and the view starts from the list after the person leaves **Plugins**. The tab passes the view with its setter as the section's owner props and the setter as each action's. `CustomServersController` opens the Remote's `watchServers` stream when the section first renders and sends each change as one call that names the revision of the list it was made on: `saveServer(draft, revision, id?)`, `removeServer(id, revision)`, or `setServerEnabled(id, enabled, revision)`. A stream that fails stays closed until **Retry**.

The Host service reads the rows from [`ctx.configEditor.configuration()`](../../boot/config-editor/README.md): every row whose module is `@deepseek-ai/dsh-mcp-manager/server`, with whether it is switched off, whether it runs or why it does not, whether the profile patch adds it, and its config as written when the form can read it. `watchServers` sends the list at subscription and again after each `app-boot/config-reload`, each `plugin-manager/changed`, and each change made through the service. The list's revision is a digest of the rows' ids, configs, and switches, and of which rows the profile patch adds. While the configuration editor, the plugin manager, credentials, or the MCP manager is absent, the service answers `{ available: false }` and the section renders nothing.

The Host service runs one change at a time. It refuses a stale revision with `connectors/conflict`, which the section reports before it reopens the stream, and answers the first refused step with `connectors/refused`. A save validates the draft with the form's own rules and with the row plugin's `Config`, removes a dropped OAuth grant, writes the row with the editor's `insert()` or `editRow()`, stores the secrets, and deletes the secrets the row stopped using. A refused write stores nothing, and the manager connects the written row again once a secret it references is stored. A removal removes the grant, calls the editor's `remove()`, and deletes the server's secrets. A switch calls `pluginManager.setPluginEnabled`, which writes it to the profile patch, and any answer other than `applied` is a refusal. The grant of a server that is on is removed with `mcpManager.signOut`. For a server that is off or did not start, the service deletes the record its `oauth.credentialKey` names from credentials, unless another server row names the same record or the name of a server the manager holds forms its key: a connector's server keeps its grant under `mcp-client/<name>`.

While the MCP account service and the configuration editor run, the Host service registers each OAuth server row that is on with `ctx.mcpAccounts` under the key `mcp:<name>`, with copy that names the server, and follows the same changes as the stream. Each such row renders the `connector.account` Factory of [`ui-connector-account`](../../client/ui-connector-account/README.md) in its `status` presentation, and its page renders the `section` presentation. Server names that differ only in case, `-`, or `_` would share a credential reference and are refused, as are header or environment names of one server that map to one reference. A save is also refused when two of its secret rows would store their values under one reference, when another row uses one of its own `MCP_<NAME>_` references, when its draft keeps a stored secret under a reference the saved row does not use, or when a header or environment row is named `__jsExpr`, which the Loader would evaluate as a `!!js` expression.

`scanImports()` answers one `ImportSource` per file, the Codex file first: `missing`, `unreadable` for a file-system failure or for text that does not parse, or `read` with one `ImportItem` per server entry. The Host takes `CODEX_HOME` and `CLAUDE_CONFIG_DIR` from the `process` layer of the [launch environment](../../util/launch-environment/README.md), so a `.env` file does not relocate the files. `src/import-codex.ts` reads the TOML with `smol-toml` and `src/import-claude-code.ts` reads the JSON, each by its tool's field rules, and `src/import-shared.ts` turns a readable entry into the draft the form would save, or into the reason it cannot. The Host then decides each draft as a save would: against the row plugin's `Config`, the names of the rows and of the manager's servers, and the credential references other rows use. An item's id names its source, project, and server name. Its digest covers the entry as read and the reason it is blocked, under a random key of the service instance. An item carries the names of its headers, environment variables, and credential references, and whether each reference has a value; no value leaves the Host. Codex passes a command the variables its `env_vars` names, and the manager passes a command the Host's environment without the [credential-named variables](../../mcp/mcp-client/README.md), so the import writes an environment row only for those.

`importServers(picks)` takes the `ImportPick` of each picked item, its id and digest, and answers one `ImportResult` per pick, in the order of the picks. Inside one of the service's serialized changes, it reads the files and the rows again, skips a pick whose digest differs or that the rows now refuse, and writes the others in turn as a save of a new server; an item the write refuses does not stop the rest. The digests of a preview that an earlier service instance answered all differ, so such a preview imports nothing and the dialog reads again. After that change, the service probes, in parallel, each written remote server that names no authentication and whose references all have values, with the manager's `probe()`. A failure that sets [`authorizationRequired`](../../mcp/mcp-client/README.md) starts a second serialized change, which edits the row to OAuth. When the row no longer equals what the import wrote, or the edit is refused, the row stays and the outcome says so. An imported OAuth server keeps its grant under the credential key `mcp-client/<name>`, with the name in lower case, `-` for `_`, and `server-` before it when it does not start with a letter. `ImportServersController` calls `scanImports()` when the dialog opens and drops the answer of a scan the dialog no longer waits for. It ignores a close while an import runs, because the Host cannot stop one and its outcomes show only in the dialog, and scans again when every pick was skipped. The stream sends the list after each of the import's changes, so the section shows the new rows.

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

- The list names only connectors that DSH releases; a new connector adds its package name, copy, and icon here. A row's title and description are this package's copy and must follow the connector's own display title; no check compares the two.
- Rows show no account connection state; the connector's page shows it. The account guidance a connector offers after **Enable now** appears on the Installed tab.
- Switching a connector on from the tab shows no account guidance, and a change that waits for a restart shows no restart notice; the switch on the connector's Installed card shows both. The tab's switch sends no `plugin_toggle` analytics event.
- Installing needs the connector package published at the running DSH version; a development build installs connectors with `dsh plugin add` instead.
- A custom server cannot share its name with a server that a loaded connector registers, because the manager refuses the second registration of a name: a save under that name is refused, and when such a connector loads beside an existing custom server, whichever of the two registers second does not start. Both would keep their OAuth grant under `mcp-client/<name>`.
- The section shows a row's config as written, so a secret that a composition file holds as a plain value, instead of a credential reference, appears in the form.
- A row whose config a home patch or a command-line overlay overrides cannot be saved, and a switch that such a layer decides does not change.
- In a profile without hot reload, a switch is saved to the profile patch and takes effect at the next start; the tab reports that and keeps showing the running state.
- A server's page keeps the values it opened with: when the row changes elsewhere while the page is open, a save replaces the fields the form edits with the page's values.
- When a change made outside the tab, such as a hand edit of the profile patch, introduces a row that does not start, the Host applies the change but sends no list, because `app-boot/config-reload` follows only a reload that introduces no failed row. An open tab shows the change with its next list.
- An OAuth server whose row names no credential key needs a name of lowercase letters, digits, and `-` that starts with a letter, because the name then forms the credential key of its grant.
- A local command runs on the Host with the person's permissions, outside the sandbox.
- The import reads the two files and nothing else: not a repository's `.mcp.json` or `.codex/config.toml`, and not any other place either tool takes servers from.
- The import reads no sign-in or token of either tool, so an imported OAuth server needs **Connect** in DSH.
- A Claude Code local-scope server applies to one project there. Imported, it is a row of the profile and serves every session.
- The import stores as secrets only literal header values and the literal values of environment variables whose names contain `KEY`, `PASSWORD`, `SECRET`, or `TOKEN`. A secret written into a command argument, a URL, another environment variable, or the text beside a `${NAME}` in a Claude Code value is copied into the profile patch as written, and the dialog shows each command and URL in full.
- A value entered on a server's page for a reference named after an environment variable, such as `GITHUB_TOKEN`, is stored under that name, which is not one of the server's own `MCP_<NAME>_` references, so neither an edit nor the server's removal deletes it.
- These servers cannot be imported: a Claude Code server of a type other than `stdio`, `http`, or `streamable-http`, such as `sse` or `ws`; an entry that builds its headers with a helper command; a Codex entry with an OAuth client secret, an `auth` value other than `oauth`, or an `environment_id` other than `local`; and the `node_repl` and `computer-use` entries that run tools inside the Codex application.
- An entry is also refused when the row cannot keep one of its values: a `${…}` expression other than Claude Code's `${NAME}`, which covers every `${…}` of a Codex entry and Claude Code's `${NAME:-default}`; a URL whose scheme or host comes from a variable; or a name the server form refuses, which is one longer than 32 characters or with a character other than a letter, a digit, `-`, or `_`.
- The import drops the fields that the form and the two timeouts do not cover, among them Codex's tool allow and deny lists, approval settings, and `oauth_resource`, and Claude Code's `oauth.callbackPort` and `oauth.authServerMetadataUrl`.
- `CODEX_HOME` and `CLAUDE_CONFIG_DIR` are read as the Host process inherited them. A variable exported only in the terminal that runs the tool does not reach a Host started elsewhere, which then reads the default locations.
- A remote server that answers HTTP 401 because it expects a key its entry does not carry is taken for a server that requires OAuth, so the import switches its row to OAuth. Its page switches it back.
- DSH does not set `CLAUDE_PROJECT_DIR`, which Claude Code sets for the servers it starts.
- An imported command that names no working directory runs in the Host's working directory, which need not be the directory its tool started it in, so a relative path in it can stop resolving.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
