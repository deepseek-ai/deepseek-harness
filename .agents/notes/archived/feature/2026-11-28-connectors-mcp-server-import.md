# Agent Note: Importing MCP servers from Codex and Claude Code

Status: implemented
Archived: 2026-12-13

English | [中文](2026-11-28-connectors-mcp-server-import.zh.md)

## Problem

A person who already runs MCP servers in Codex or Claude Code adds each of them to DSH by retyping it into the server form of the [Connectors tab](../../../../packages/experimental/client-ui-connectors/README.md), the page that [adds custom servers](2026-11-04-connectors-custom-mcp-servers.md). Both tools keep their servers in a file with fields of its own: Codex in a TOML file, Claude Code in a JSON file that also holds servers per project. An entry can hold secrets, a command that runs on the Host, and authentication settings that a DSH row expresses in another way or not at all.

## Decision

The tab's **Import MCP servers** action opens a dialog over one Host scan. `scanImports()` reads the two files and answers every server entry as an item: its name, the command line of a local command, and the reason when it cannot be imported. The scan writes nothing and connects to no server. The dialog lists the items by name, one tool's file at a time behind a switch with two segments, and opens with the importable items picked, except the two kinds the next paragraph names. Its **Import** button imports the picked items of both lists. While a local command is picked, the button opens one confirmation that names the picked commands, and the import waits for the acknowledgement there that the commands run with the person's permissions, outside the sandbox.

The scan reads the user-level `config.toml` of Codex and the `.claude.json` of Claude Code. From the second it takes the user scope and the local scope, the servers the file keeps per project, because `claude mcp add` writes to the local scope unless told otherwise. A local-scope server applies to one project in Claude Code and to every session once it is a DSH row, so these items are listed under their project's folder and are not picked; a local-scope command is written with that directory as its working directory. An entry its source has switched off is listed and not picked. The Host takes `CODEX_HOME` and `CLAUDE_CONFIG_DIR`, which locate the two files, from the environment its process inherited, so the `.env` file of the directory DSH starts in cannot direct the import to another file.

An import copies what locates a server and nothing that authenticates it: the name with the URL of a remote server, or the name with the command and its arguments. It reads no header, token, OAuth setting, or environment variable, and stores no secret. A remote server is written without authentication, and the person sets a token, OAuth, headers, or environment variables on the server's page, as for a server added by hand. A line under the dialog's title says what is copied.

The import is one Host operation. The browser sends back only the id and the digest of each picked item. `importServers(picks)` reads the files again inside one serialized change, skips an item whose digest differs, and writes every other item with the steps that save a new server from the form: the form's validation, the row plugin's `Config`, and the configuration editor's `insert()`. An imported server is therefore the row a form save writes, the import keeps no record of its own, and a refused item does not stop the others. A URL does not reach the browser, and a digest is computed under a random key of the service instance, so it tells nothing of the URL it covers.

The scan lists an entry a row cannot express with the reason, and such an item cannot be picked: a transport other than a local command or Streamable HTTP, a `${…}` expression in the command, an argument, or the URL, a name the form refuses or that a row or a connector's server already holds, and the entries the Codex application writes for tools that run inside it.

## Alternatives considered

**Carrying the authentication over.** An earlier form of the import converted the tools' authentication settings. Literal headers and tokens went to the credentials service, a value a tool reads from an environment variable became a credential reference of that name, an entry with an OAuth client became an OAuth row, and one connection after the import switched a server that answered HTTP 401 to OAuth. Each rule needed a state of its own in the dialog, such as a reference without a value or a server that waits for its account, and each decided some entries wrongly, such as a server that answers 401 because it expects a key. The person who imports a server knows how it authenticates, so the import leaves that to the server's page.

**One list for both files.** The dialog first listed both files in one list, with a section per file and per project and, for each server, its URL or command and the names of its headers. With authentication left out, a row needs the name alone, and a switch between the two tools keeps each list short.

**Writing without a preview.** One click that writes every readable entry would start local commands without the confirmation the tab asks for before a local command starts, would make project-local servers serve every session unasked, and would have no place to show why an entry cannot be imported.

**Converting the file into the profile patch.** A patch writer of the import's own would repeat the configuration editor's lock, its refusal of a write a higher layer overrides, and its restoring of the patch when a row does not start. The import uses the [save steps of the form](2026-11-04-connectors-custom-mcp-servers.md) instead.

**One `saveServer` call per server from the browser.** Each save changes the list's revision, so the next call of a batch would be made on a stale revision unless the browser waited for the stream between calls, and every URL would travel to the browser and back.

**A plugin that registers the other tool's servers with the manager at start.** Such servers would not be rows: the tab could not edit, switch, or remove them.

**Claude Code's user scope only.** `claude mcp add` writes to the local scope by default, so a scan of the user scope alone would miss every server added with the default command.

**Repository files.** A repository's `.mcp.json` and `.codex/config.toml` are written by the repository, and Claude Code asks for approval before it uses a `.mcp.json` server. The import has no project to take them from, and its rows serve every session.

**A list revision on the import.** Every other change of the tab names the revision of the list it was made on. The import decides each item at the write, against the rows as they are then and the files as read again, and the digest refuses an entry that changed. A revision would refuse the whole import for any change of the list while the dialog was open.

**Importing an entry its source has switched off as a row that is off.** The editor's `insert()` starts the row it adds, and switching a row off is a second change, so such an entry would start once in any case. It is listed without being picked, and a picked one is imported switched on.

## Consequences

An imported server is a custom server like any other: its page edits it, its switch stops it, and its removal deletes it. A name a row already holds is listed as taken, so a repeated import adds only the servers that are new. The tab's package takes `smol-toml` as a runtime dependency to parse the Codex file.

The import starts commands that files written by other programs name. The confirmation lists each command and asks for the acknowledgement, and as with the form's confirmation, the tab asks and the Host method does not check. A secret written into a command argument or a URL is copied into the profile patch as written. DSH rows have no tool lists or approval settings, so an imported server offers all its tools, whatever limits its source entry placed on them.

An imported server that needs a token, OAuth, a header, or an environment variable does not work until the person sets it on the server's page. The tab's list shows no connection state for a row without OAuth, so nothing there says that such a server fails to connect; the server's page tests the connection. A local-scope server, once imported, serves every session.
