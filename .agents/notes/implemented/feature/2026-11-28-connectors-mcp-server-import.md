# Agent Note: Importing MCP servers from Codex and Claude Code

Status: implemented

English | [中文](2026-11-28-connectors-mcp-server-import.zh.md)

## Problem

A person who already runs MCP servers in Codex or Claude Code adds each of them to DSH by retyping it into the server form of the [Connectors tab](../../../../packages/experimental/client-ui-connectors/README.md), the page that [adds custom servers](2026-11-04-connectors-custom-mcp-servers.md). Both tools keep their servers in a file with fields of its own: Codex in a TOML file, Claude Code in a JSON file that also holds servers per project. An entry need not say whether its remote server uses OAuth, because both tools find that out when they connect, while a DSH server row uses OAuth only when its config carries `oauth`. An entry can hold secrets and a command that runs on the Host, and some entries name things a DSH row cannot express.

## Decision

The tab's **Import MCP servers** action opens a dialog over one Host scan. `scanImports()` reads the two files and answers every server entry as an item: its name, its URL or command, the names of its headers, environment variables, and credential references, and the reason when it cannot be imported. The scan writes nothing and connects to no server. The dialog opens with the importable items picked, except the two kinds the next paragraph names, and its **Import** button imports the picked ones. While a local command is picked, the button waits for one acknowledgement that the picked commands run with the person's permissions, outside the sandbox.

The scan reads the user-level `config.toml` of Codex and the `.claude.json` of Claude Code. From the second it takes the user scope and the local scope, the servers the file keeps per project, because `claude mcp add` writes to the local scope unless told otherwise. A local-scope server applies to one project in Claude Code and to every session once it is a DSH row, so these items are listed under their project directory and are not picked; a local-scope command is written with that directory as its working directory. An entry its source has switched off is listed and not picked. The Host takes `CODEX_HOME` and `CLAUDE_CONFIG_DIR`, which locate the two files, from the environment its process inherited, so the `.env` file of the directory DSH starts in cannot direct the import to another file.

The import is one Host operation. The browser sends back only the id and the digest of each picked item. `importServers(picks)` reads the files again inside one serialized change, skips an item whose digest differs, and writes every other item with the steps that save a new server from the form: the form's validation, the row plugin's `Config`, the configuration editor's `insert()`, and the credentials service for the secrets. An imported server is therefore the row a form save writes, the import keeps no record of its own, and a refused item does not stop the others. Literal header values, a literal bearer token, and the literal values of environment variables whose names contain `KEY`, `PASSWORD`, `SECRET`, or `TOKEN` go to the credentials service. A value the source tool takes from an environment variable becomes the credential reference of that variable's name, which resolves from a stored value or from the environment DSH started in, and the scan reports each reference that has no value. The value of a header or an environment variable does not reach the browser, and a digest is computed under a random key of the service instance, so it tells nothing of the values it covers.

An entry that names an OAuth client ID or scope, and no `Authorization` header, is written as an OAuth row. A remote entry that names no authentication at all is written without OAuth, and after the writes the service connects to it once with the manager's `probe()`. [`mcp-client`](../../../../packages/mcp/mcp-client/README.md) sets `authorizationRequired` on the failed probe when the server answers HTTP 401, and the import then edits the row to OAuth as choosing OAuth on the server's page does. A server that connects without authorization keeps the row as written. So does a server that fails in another way or does not answer, and the item's outcome then says that the connection did not show whether authorization is required. An entry that carries a bearer token or an `Authorization` header, a local command, and a server one of whose references has no value are not probed.

The scan lists an entry a row cannot express with the reason, and such an item cannot be picked: a transport other than a local command or Streamable HTTP, headers built by a helper command, an OAuth client secret, a `${…}` expression a credential reference cannot replace, a name the form refuses or that a row or a connector's server already holds, and the entries the Codex application writes for tools that run inside it. The import drops the fields a row has no counterpart for, among them Codex's tool allow and deny lists and approval settings.

## Alternatives considered

**Writing without a preview.** One click that writes every readable entry would start local commands without the confirmation the tab asks for before a local command starts, would make project-local servers serve every session unasked, and would have no place to show why an entry cannot be imported or which reference has no value.

**Converting the file into the profile patch.** A patch writer of the import's own would repeat the configuration editor's lock, its refusal of a write a higher layer overrides, and its restoring of the patch when a row does not start, and it would copy literal secrets into the patch. The import uses the [save steps of the form](2026-11-04-connectors-custom-mcp-servers.md) instead.

**One `saveServer` call per server from the browser.** Each save changes the list's revision, so the next call of a batch would be made on a stale revision unless the browser waited for the stream between calls. A save of a new server also takes only the form's fields, which leaves out the timeouts and the credential key, and every secret would travel to the browser and back.

**A plugin that registers the other tool's servers with the manager at start.** Such servers would not be rows: the tab could not edit, switch, or remove them, and an OAuth server among them would have no account to connect.

**An authentication choice per item in the dialog.** The entry does not say whether its server uses OAuth, and the person often does not know. A wrong choice shows late: a row without OAuth whose server requires it does not connect, and the list shows no connection state for such a row; a row with OAuth whose server needs none waits for an account it does not need.

**Asking the source tool.** `codex mcp list --json` reports an authorization status, but it comes from a discovery request with a short time limit and reads `unknown` when that request fails. `claude mcp list` prints no machine-readable list and connects to every server.

**Detecting OAuth when a row connects, as both tools do.** A row would then sign in without `oauth` in its config, which changes the client's connection, the manager's authorization methods, which require `oauth`, and the account registration, which covers rows with `oauth`. Importing a server does not need that redesign: the probe decides once.

**A check before the write, or an HTTP request sent outside the MCP client.** A probe of a server that is not registered would need a new manager method with this one caller. A request the Host service sends itself would not pass the MCP client, which expands the entry's templates and applies its timeouts, and a check made for the preview would contact every listed URL before the person confirms.

**Reading the probe's message.** The failure's text is diagnostic wording, and the probe already classifies the failure, so a typed field reports that classification. The HTTP 401 condition for an entry without `oauth` lives in the probe alone, because the function that classifies OAuth failures also serves live connections and token refresh.

**Claude Code's user scope only.** `claude mcp add` writes to the local scope by default, so a scan of the user scope alone would miss every server added with the default command.

**Repository files.** A repository's `.mcp.json` and `.codex/config.toml` are written by the repository, and Claude Code asks for approval before it uses a `.mcp.json` server. The import has no project to take them from, and its rows serve every session.

**Carrying the tools' sign-ins over.** The tools keep OAuth tokens in the operating system's keychain or in credential files of their own, which the import does not read. A DSH grant is bound to DSH's redirect address and client registration, so another client's tokens do not fit it. An imported OAuth server is connected again in DSH.

**Renaming a server whose name cannot form a credential key.** A row's grant is kept under `mcp-client/<name>` unless the row names a key, and a key takes lowercase letters, digits, and `-`, starting with a letter. The import keeps the name the person knows from the source tool and writes a key formed from it.

**A list revision on the import.** Every other change of the tab names the revision of the list it was made on. The import decides each item at the write, against the rows as they are then and the files as read again, and the digest refuses an entry that changed. A revision would refuse the whole import for any change of the list while the dialog was open.

**Importing an entry its source has switched off as a row that is off.** The editor's `insert()` starts the row it adds, and switching a row off is a second change, so such an entry would start once in any case. It is listed without being picked, and a picked one is imported switched on.

## Consequences

An imported server is a custom server like any other: its page edits it, its switch stops it, and its removal deletes its grant and the secrets the import stored for it. A name a row already holds is listed as taken, so a repeated import adds only the servers that are new. The tab's package takes `smol-toml` as a runtime dependency to parse the Codex file. The `authorizationRequired` field belongs to the failure every probe caller receives, so the server page's connection test receives it too.

The import starts commands that files written by other programs name. The dialog lists each command and asks for the acknowledgement, and as with the form's confirmation, the tab asks and the Host method does not check. A secret written into a command argument, a URL, an environment variable without a credential-like name, or the text beside a `${NAME}` in a Claude Code value is copied into the profile patch as written, and the dialog shows each command and URL in full. DSH rows have no tool lists or approval settings, so an imported server offers all its tools, whatever limits its source entry placed on them.

The HTTP 401 rule matched each of the eleven public servers it was checked on: the six that offer OAuth answered an unauthenticated request with 401, and the five that need no account or take only a key answered 200. A server that answers 401 because it expects a key its entry does not carry is switched to OAuth as well; its page switches it back. A server that does not answer the one connection stays without OAuth, and its outcome in the dialog is the only sign, because the list shows no connection state for a row without OAuth. An imported OAuth server is signed in again in DSH, and a local-scope server, once imported, serves every session.
