# Computer use

English | [中文](computer-use.zh.md)

Computer use lets the agent follow your instructions to complete tasks in desktop apps on macOS and Windows. Based on what is visible in the app window, the model decides where to click, what to type, or when to scroll; DeepSeek Harness (DSH) runs each action on your computer and returns the results so the model can choose the next step.

To expose computer use to external apps such as Claude Code, Cursor, or VS Code, see [Computer use MCP](./computer-use-mcp.md).

## Table of Contents

- [Turn computer use on or off](#enable-computer-use)
- [Give the agent a task](#give-the-agent-a-task)
- [Usage tips and preferences](#usage-tips-and-preferences)
- [Building from source: permissions and security](#building-from-source-permissions-and-security)
- [Limitations](#limitations)
- [Further Exploration](#further-exploration)

<a id="enable-computer-use"></a>
## Turn computer use on or off

Starting with DSH 0.3.0-rc.3, computer use is on by default. To turn it on or off, open **Plugins** in the sidebar and use the **Computer use** switch under **Built-in plugin settings**.

![The Computer use switch under Built-in plugin settings](computer-use-enable.png)

On **macOS**, open the **Computer use** plugin page and grant both permissions under **System permissions**:

1. Click **Request permission** next to **Accessibility**.
2. In System Settings, turn on access for the helper shown in the prompt (`DSH Computer Use.app` for packaged releases, or `DSH Computer Use Dev.app` for source builds). If it is not listed, drag it into the list first.
3. Repeat for **Screen Recording**. Return to the plugin page and check that both permissions show **Allowed**.

![Request both permissions, enable DSH Computer Use in System Settings, and confirm access in DSH](computer-use-mac-permissions.png)

On **Windows**, there are no extra system permissions to grant here. Keep your desktop unlocked while computer use is running.

<a id="give-the-agent-a-task"></a>
## Give the agent a task

Tell the agent what you want to do in plain language (configure an image-capable model if your tasks need screenshots). When DSH asks for access, check the app name and click **Allow** to continue. **The agent can control only apps you approve.**

![DSH asks for permission to control Calendar. The checkbox lets you save your decision.](computer-use-app-approval.png)

**Allow** applies to the current session (including its subagents). Check **Remember my choice for this app** to carry your choice into future sessions as well; you can reset saved permissions anytime under **Saved application permissions** on the **Computer use** plugin page.

<a id="usage-tips-and-preferences"></a>
## Usage tips and preferences

Before granting access, check that the app supports automated control and that its terms of use allow you to automate the task.

We recommend **PTC mode** so the agent can operate apps and call other tools in the same program. Other modes provide the `cua_run_code` tool with a persistent `cua` object.

On the **Computer use** plugin page, **Preferences** lets you adjust three switches:

- **Show live previews** (on by default in Desktop) — shows live window previews of controlled apps inside DSH.
- **Show operation animations** (on by default) — draws a border and virtual pointer on operated windows. Turn it off if a task needs precise timing, rapid input, or lower overhead.
- **Allow requests to use the system mouse and keyboard** (off by default) — the agent simulates keystrokes and clicks in the background whenever possible. Some apps need to be in the foreground or require direct control of your mouse and keyboard. Turn this switch on so the agent can ask for your permission once per session when an app genuinely requires it.

<a id="building-from-source-permissions-and-security"></a>
## Building from source: permissions and security

If you build DSH from source, read this section to avoid macOS permission issues and Windows Smart App Control blocks. The DSH Desktop app already ships a signed helper.

### macOS

Source builds use an ad hoc signature for `DSH Computer Use Dev.app` by default, so you can run the helper without a developer certificate. Follow the [permission steps above](#enable-computer-use) and select **DSH Computer Use Dev**.

If a rebuild changes the helper's code hash, macOS may ask for permission again. If access fails even though the switches are on, remove `DSH Computer Use Dev.app` from the affected permission lists, return to the plugin page, and follow the prompts to add and enable the rebuilt helper.

To avoid repeated permission prompts when switching Git branches and rebuilding, reuse a local signing identity. Open the DSH repository in your coding assistant and ask it to configure signing:

> Use the `dsh-cua-macos-signing` skill to create or reuse a local signing identity for the Computer Use helper. Configure my current DSH home to use it for future source builds. Preserve my existing settings.

You still grant both permissions manually the first time. The skill stores the keychain and its password under `~/.cua-macos-keys/`, and other processes running under your account can use this identity. If the keychain locks after a restart, ask your coding assistant to use the same skill to unlock it.

### Windows

If Smart App Control blocks the locally compiled helper, you have three options:

1. **Sign the helper.** Use a valid code signing certificate from a [trusted provider](https://learn.microsoft.com/windows/apps/develop/smart-app-control/code-signing-for-smart-app-control). A self-signed certificate is insufficient.
2. **Turn off Smart App Control and restart DSH.** In [Windows Security](https://support.microsoft.com/en-us/windows/security/windows-security/app-browser-control-in-the-windows-security-app), open **App & browser control → Smart App Control settings** and select **Off**. This disables the protection for all apps on the device.
3. **Reuse the signed helper from the Desktop app.** This works with any mode and lets you keep Smart App Control turned on.

#### Use the signed Desktop helper

1. Install the Windows x64 DSH Desktop app and locate `dsh-cua-windows.exe` under `resources\app.asar.unpacked` in the installation directory. Leave it in place alongside its runtime files.
2. Open `$DSH_HOME/profiles/<profile>/cordis.patch.yml` (`DSH_HOME` defaults to `~/.dsh`). Replace `<profile>` with the profile where you enabled computer use, such as `desktop` or `web`.
3. Set `helperPath` to the executable's absolute path. If you already have a `cua-windows` entry, add only `helperPath` to its `config` and keep the other settings. Otherwise, add this entry with your actual path:

   ```yaml
   - id: cua-windows
     config:
       helperPath: 'C:\DSH\resources\app.asar.unpacked\dsh\node_modules\@deepseek-ai\dsh-cua-windows\native\bin\win-x64\dsh-cua-windows.exe'
   ```

4. Restart DSH. It uses the helper at `helperPath` and skips local compilation.

<a id="limitations"></a>
## Limitations

- Computer use supports macOS 14 or later and Windows 11 x64. Packaged Desktop and npm installations ship the Windows x64 helper; Windows ARM64 requires building the helper and setting `helperPath` (see the [Windows provider guide](../../../packages/computer-use/cua-windows/README.md#setup)). WSL is not supported.
- Some system apps on macOS and Windows do not support computer use. On Windows, apps running with elevated privileges (such as administrator) cannot be controlled from a standard user session.
- A locked screen on macOS or Windows, or a User Account Control (UAC) prompt on Windows, blocks the agent. Unlock your computer or respond to the prompt to continue.

<a id="further-exploration"></a>
## Further Exploration

- [Computer use MCP](./computer-use-mcp.md) — connect Claude Code, Cursor, or VS Code to DSH's computer use MCP server.
- [Computer use subsystem](../../subsystems/computer-use.md) — provider registration, events, and shared capabilities.
- [Shared CUA package](../../../packages/computer-use/cua/README.md) — object API, permissions, and `cua_run_code`.
- [macOS provider](../../../packages/computer-use/cua-macos/README.md) and [Windows provider](../../../packages/computer-use/cua-windows/README.md) — platform options, helper builds, and interaction rules.
