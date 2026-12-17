---
kind: upgrade-guide
description: "A profile whose `credentials` entry cannot activate now stops at startup instead of starting without a credential store."
---

# The `credentials` entry is required at startup

English | [中文](guide.zh.md)

## Change

The Loader entry with id `credentials` joins the entries that must activate at startup. Before, a `credentials` entry that failed to activate produced one warning and the process kept running; in the shipped `web` profile it then never printed its address, because token authentication waits for the credential store. Now `dsh` prints `startup failed`, lists `credentials (required)` with the provider's error, saves the startup diagnostics, and exits with code 1. Desktop shows its startup recovery dialog.

This affects every profile that enables an entry with id `credentials`, including a composition that replaces `@deepseek-ai/dsh-credentials-local` with another provider under that id. Among the shipped profiles, `web`, `acp`, `sdk`, and `sdk-preset` enable the entry, as does Desktop. `headless` disables it, and `sdk-minimal` and `cua-mcp` do not include it; those three are unaffected.

The shipped provider fails to activate when `$DSH_HOME/.credentials.yaml` has invalid YAML, an unsupported `version`, an inadmissible `refs` or `records` entry, permission bits beyond its owner, or cannot be read.

## Migration

1. Start the application. When startup stops with `credentials (required)`, read the provider's error below that line.
2. For a rejected document, fix the line the error names, or rename the file to start with no saved credentials and set sign-ins and API keys up again. For a permission error, run the `chmod 600` command the error prints.
3. A composition that must run without a credential store disables the entry in its patch:

   ```yaml
   - id: credentials
     disabled: true
   ```

4. Start again and confirm that no `startup failed` report appears and, for `dsh web`, that the address line is printed.
