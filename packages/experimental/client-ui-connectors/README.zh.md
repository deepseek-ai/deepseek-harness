---
description: "启用插件工作区的“连接器”分组，用来列出、安装和打开官方连接器，并管理自定义 MCP 服务器。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-client-ui-connectors

[English](README.md) | 中文

## 概述

开启“连接器”后，Web 或 Desktop 的“已安装”插件工作区会增加“连接器”分组。分组列出自定义 MCP 服务器与官方连接器，支持预览和安装未安装的连接器、启停已安装的连接器并打开详情面板连接账号。通过分组的 `+` 按钮和服务器条目，可添加、编辑、测试、删除或从其他编程工具导入自定义 MCP 服务器，并查看 OAuth 账号。自定义服务器是 profile 的 MCP 行，bundle 关闭时仍会运行。随附 profile 默认在“实验性插件”下停用此 bundle。

## 目录

- [使用本包](#use-this-package)
- [实现原理](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

自定义 MCP 编辑器与内置设置共享 960px 的最大宽度，并在工作区详情内容列中水平居中。紧凑布局保留工作区侧边留白，新建与导入弹窗沿用各自布局。

打开**插件**，在**实验性插件**下启用**连接器**。也可在目标 [profile](../../boot/app-boot/README.zh.md#profiles) 的 `package.json` 中，将 `@deepseek-ai/dsh-client-ui-connectors` 加入 `dsh.profile.bundles`。之后“已安装”侧栏的“内置”与“实验性”之间会出现“连接器”分组；关闭这个 bundle 会移除该分组，并将已安装的官方连接器恢复回“已安装”分组。

每一行以界面语言显示连接器的品牌图标、名称和简介。点选 profile 未持有的官方连接器会在工作区打开它的详情视图，显示该连接器的图标、名称、**未安装**、简介、16:9 功能预览、**安装**，不显示版本信息区及其分隔线。**安装**使用带包加号图标的共享 primary 按钮，与详情启用控件保持相同的 36px 高度（粗指针下为 44px），点击后打开插件页的安装对话框并直接进入检查步骤，安装目标是该连接器在当前 DSH 版本的包；安装完成后，对话框提供**立即启用**。构建中没有 DSH 版本时，不显示“安装”。已安装的连接器显示一个开关，连接器已启用时开关为开，点选后在工作区打开标准包详情页。已安装的连接器无论这个 bundle 是否开启都会继续运行。

profile 运行 [MCP 管理器](../../mcp/mcp-manager/README.zh.md)、[配置编辑器](../../boot/config-editor/README.zh.md)、[插件管理器](../../boot/plugin-manager/README.zh.md)和凭据服务时，官方连接器下方会出现自定义服务器区块。区块列出 profile 组合中的每一个 MCP 服务器行，无论这一行由 profile 补丁添加，还是由 bundle 等其他组合层添加，也无论它是开启还是关闭。连接器注册的服务器没有对应的行，不在列表中。每一行显示默认插件图标、服务器的名称、URL 或命令和开关。已开启且使用 OAuth 的服务器还显示账号状态，已开启但未能启动的服务器显示原因。表单无法读取的行显示**无法识别的条目**，既不能打开也不能开关：它的配置没有 `serverName`，或者指定了 `stdio` 和 `streamable-http` 之外的传输方式，或者含有 `!!js` 表达式。

**添加 MCP 服务器**（`+`）位于**连接器**分组标题行末端，点击后打开包含**添加 MCP 服务器**与**导入 MCP 服务器**的菜单。两个动作均打开弹窗，所选详情及其草稿保持挂载。新服务器保存成功后关闭弹窗，并在详情区选中其编辑表单。导入完成后关闭弹窗，并选中第一个成功导入的服务器；部分成功时先保留结果，关闭后再选中。点选已有或已导入的自定义服务器条目，则在详情区打开该服务器的编辑表单。页面可以编辑远程服务器：填写 URL，选择无认证、Bearer 令牌或 OAuth（可选填 Client ID 和 Scope），并可添加请求头；也可以编辑本地命令：填写启动命令、每行一个参数、环境变量和可选的工作目录。新建的服务器保存为 profile 补丁中的 `mcp-server-<名称>` 行，保存后即为开启状态，名称此后不能更改。保存已有的服务器时，表单所编辑的字段被替换，行的其他字段保持不变；OAuth 服务器还保留 `oauth` 中 Client ID 和 Scope 之外的字段，其中包括其授权的凭据键。行没有写凭据键时，保存会写入 `mcp-client/<名称>`。Bearer 令牌和标为密钥的请求头或环境变量行保存在凭据服务中，行里写入的是 `${credential:MCP_<名称>_<字段>}` 引用，不保存值本身。

本地命令以用户权限在这台电脑上运行，不经过沙箱，所以在它启动之前，标签会先请用户确认：保存本地命令时（服务器处于关闭状态的除外），打开本地命令的开关时，以及在导入对话框中为其中选中的本地命令确认一次。保存之后，已开启的服务器必须在运行：它的行用保存的配置无法启动时，Host 恢复 profile 补丁并报告原因。关闭的服务器保存时不会启动，所以其中被 MCP 管理器拒绝的内容，要到开启服务器时才显示。打开开关后未能启动的服务器保持开启状态，并在它的行和页面上显示原因。

已保存服务器的页面在服务器已开启且使用 OAuth 时显示账号区块，其中有**连接**、**退出登录**和**重试**。**测试连接**在服务器开启期间出现；它对已保存的行运行管理器的探测，所以表单有未保存的修改时不可用，结果显示工具数量或失败原因。保存成功后，表单显示已保存的条目，因此没有未保存的修改，也不再保留刚输入的密钥值。页面打开期间，它的服务器在别处被删除，或者它的行变成表单无法读取的行时，一条提示会取代表单和其中未保存的修改，面包屑回到标签中的列表。

页面上的**删除**会移除 profile 补丁添加的行，同时删除服务器的 OAuth 授权和为它保存的密钥。其他组合层添加的行可以编辑或关闭，但不能删除。编辑时去掉 OAuth 会先删除授权，每次保存编辑都会删除这一行不再引用的密钥。删除和编辑都不会删除其他行仍在引用的密钥，无论那一行是开启还是关闭。每次保存、删除和开关都由 Host 作为一次操作执行，遇到第一个被拒绝的步骤即停止。

**导入 MCP 服务器**打开一个对话框，按名称列出五个文件中的 MCP 服务器：Codex 的用户级 `config.toml`，位于 `CODEX_HOME` 所指的目录或 `~/.codex`；Claude Code 的 `.claude.json`，位于 `CLAUDE_CONFIG_DIR` 所指的目录或用户主目录；Kimi Code 的用户级 `mcp.json`，位于 `KIMI_CODE_HOME` 所指的目录或 `~/.kimi-code`；ZCode 的用户级 `config.json`，位于 `~/.zcode/cli`；Antigravity 的用户级 `mcp_config.json`，位于 `~/.gemini/config`。**Codex**、**Claude Code**、**Kimi Code**、**ZCode** 和 **Antigravity** 五个按钮排在一条轨道上，每次显示一个文件的列表：滑块滑到被按下的按钮下方，按钮保持在一行，对话框宽度不够时这一行可以横向滑动。对话框打开时显示列表中有服务器的第一个文件。Claude Code 的列表先显示用户作用域的服务器，再把本地作用域的服务器放在各自项目文件夹的名称下面。同名的自定义服务器已经有相同的 URL，或者相同的命令、参数和工作目录时，这个服务器不再列出。文件不存在、无法读取或解析时，对话框在列表的位置说明并给出文件路径；文件中没有服务器，或者其中的服务器都已导入时也会说明。无法导入的服务器会列出，但不能选中。名称旁的标签标出这样的服务器（名称被已有的服务器占用时，标签写明名称冲突）、在来源中已停用的服务器，以及与任一列表中另一个服务器同名的服务器，并在悬停、聚焦或点按时显示原因。列表打开时选中其余的全部服务器，本地作用域的服务器和在来源中已停用的服务器除外。名称相同，或者只在大小写、`-` 和 `_` 上不同的服务器中，最多选中一个：列表打开时选中其中第一个符合条件的，选中另一个会取消它。

对话框在**导入**按钮旁显示所有列表中选中的服务器总数。这个按钮写入所有列表中选中的服务器，每一个都按表单保存只有名称和 URL、或只有名称和命令的新服务器的方式写入：写成 profile 补丁中的一行，并且是开启状态，即使它在来源中已停用。远程服务器只写入 URL，不带请求头，也不带认证；命令只写入参数，不带环境变量；对话框标题下的一行文字说明了这一点。请求头、令牌、OAuth 和环境变量在导入后到服务器的页面中设置。Claude Code 本地作用域的命令在它的项目目录中运行。选中本地命令期间，按钮先打开一个列出选中命令的确认对话框；用户在其中确认“这些命令以用户权限运行，不经过沙箱”之后，导入才开始。

选中的服务器全部导入后，对话框关闭，区块列出新的服务器。否则对话框列出每个选中的服务器的结果：已导入；未导入，因为对话框读取之后，条目或标签中的服务器发生了变化；或者未完成，并给出写入被拒绝的原因，这时不留下行。选中的服务器全部因为这种变化而未导入时，对话框重新读取文件并显示新的列表。

-----

<a id="understand-the-implementation"></a>
## 实现原理

<details>
<summary>实现细节 — 点击展开</summary>

bundle 补丁插入本包自己的一行。Host 入口提供 `connectors` 服务，浏览器入口把 `connectors` 分组注册到 `ctx.pluginSections`，并把详情渲染器注册到 `plugins.section.detail`。`ConnectorsController` 在挂载时调用一次 `pluginManager.listBundles({ names })`，只读取官方连接器的 bundle；收到 `plugin-manager/changed` 和 `connection/reset` 时再次读取，只采用最新一次读取的结果。已安装的官方连接器通过 `ownedPackages` 归属到连接器分组，从而直接复用工作区标准详情页与开关且不在“已安装”分组重复列出；未安装的官方连接器在详情视图中显示功能预览和**安装**，以 `<包名>@<DSH_CLIENT_VERSION>` 调用插件页提供的 `install`。每个连接器的品牌图标是其 bundle 所声明 `icon.svg` 的副本，两张功能预览是该 bundle 的 `docs/preview.svg` 和 `docs/preview.zh.svg` 的副本，都放在 `src/client/assets/` 下；`connector-assets.client.spec.ts` 逐字节比对。详情视图在中文界面显示中文预览，在其他语言显示英文预览，与各 bundle 的 locale 文件对详情文档的选择一致。连接器名单以及每个连接器的名称、简介、图标和预览都放在本包中，所以分组不读取连接器的包也能显示 profile 尚未持有的连接器。

浏览器入口挂载生成的 `connectors` Remote。`remote:connectors` 和 `remote:mcpManager` 都存在后，它把 `CustomServersSection` 注册到 `connectors.custom`，并在 `shell.overlay` 中独立注册 `AddServerDialog`、`ImportServersOverlay`、`StdioEnableConfirmation` 与 `CustomServersFailureToast`。`ConnectorDetail` 将 `entryId`（`server:<行 id>`）映射为 `CustomServersView` 并透传 `clearSelection`，使删除服务器后清空详情选中，同时由常驻的 `CustomServersFailureToast` 在编辑器卸载后（或未选中自定义服务器时操作侧栏开关失败时）继续提示 Host 返回的冲突或拒绝原因。`CustomServersController` 在挂载时打开 Remote 的 `watchServers` 流，并把每次修改作为一次调用发出，调用中带上这次修改所依据的列表 revision：`saveServer(draft, revision, id?)`、`removeServer(id, revision)` 或 `setServerEnabled(id, enabled, revision)`。流失败后保持关闭，直到用户点击**重试**。`AddServerDialog` 与 `ImportServersOverlay` 展示期间不选择或替换工作区条目；新建弹窗使用与已有编辑器相同的 `ServerDetail` 表单和独立控件 id，打开期间在弹窗内显示失败提示，保存后通过 `pluginNavigation.openSection()` 选中新服务器。

Host 服务从 [`ctx.configEditor.configuration()`](../../boot/config-editor/README.zh.md) 读取行：模块为 `@deepseek-ai/dsh-mcp-manager/server` 的每一行，连同它是否关闭、是否在运行或为什么没有运行、是否由 profile 补丁添加，以及表单能读取时它按原样写出的配置。`watchServers` 在订阅时发送列表，并在每次 `app-boot/config-reload`、每次 `plugin-manager/changed` 以及每次经本服务做出的修改之后再次发送。列表的 revision 是一个摘要，涵盖各行的 id、配置和开关，以及哪些行由 profile 补丁添加。配置编辑器、插件管理器、凭据服务或 MCP 管理器缺失期间，服务返回 `{ available: false }`，区块不渲染任何内容。

Host 服务一次只执行一个修改。它对过期的 revision 返回 `connectors/conflict`，区块报告冲突后重新打开流；遇到第一个被拒绝的步骤时返回 `connectors/refused`。保存时，服务用表单自己的规则和行插件的 `Config` 校验草稿，删除被去掉的 OAuth 授权，用编辑器的 `insert()` 或 `editRow()` 写入行，保存密钥，再删除这一行不再使用的密钥。写入被拒绝时不保存任何密钥；行引用的密钥保存之后，管理器会重新连接已写入的行。删除时，服务删除授权，调用编辑器的 `remove()`，再删除服务器的密钥。开关调用 `pluginManager.setPluginEnabled`，由它把开关写入 profile 补丁；`applied` 之外的任何结果都是拒绝。已开启的服务器的授权通过 `mcpManager.signOut` 删除。对于关闭或未能启动的服务器，服务从凭据服务中删除它的 `oauth.credentialKey` 所指的记录，除非另一个服务器行指向同一条记录，或者管理器中某个服务器的名称构成了这条记录的键：连接器的服务器把授权保存在 `mcp-client/<名称>` 下。

MCP 账号服务和配置编辑器运行期间，Host 服务把每个已开启的 OAuth 服务器行以键 `mcp:<名称>` 登记到 `ctx.mcpAccounts`，文案中写出服务器名，并跟随与流相同的变化。每个这样的行以 `status` 形式渲染 [`ui-connector-account`](../../client/ui-connector-account/README.zh.md) 的 `connector.account` 组件工厂，它的页面以 `section` 形式渲染。只在大小写、`-` 和 `_` 上不同的服务器名会共用同一个凭据引用，因此会被拒绝；同一个服务器中对应到同一个引用的请求头名或环境变量名同样会被拒绝。以下情况的保存也会被拒绝：其中两个密钥行会把值存到同一个引用下；另一个行使用了它自身的某个 `MCP_<名称>_` 引用；草稿把一个已保存的密钥留在保存后的行不使用的引用下；或者某个请求头或环境变量行名为 `__jsExpr`，Loader 会把它当作 `!!js` 表达式求值。

`scanImports()` 为每个文件返回一个 `ImportSource`，顺序是 Codex、Claude Code、Kimi Code、ZCode、Antigravity：`missing`；`unreadable`，原因是文件系统错误或文本无法解析；或者 `read`，其中尚未被任何行持有的每个服务器条目对应一个 `ImportItem`，其余条目的数量记在 `held` 中。Host 从[启动环境](../../util/launch-environment/README.zh.md)的 `process` 层读取 `CODEX_HOME`、`CLAUDE_CONFIG_DIR` 和 `KIMI_CODE_HOME`，所以 `.env` 文件不会改变这些文件的位置。ZCode 和 Antigravity 没有这样的变量：Host 取同一层的 `HOME`，没有时取 `USERPROFILE`，作为它们的文件所在的用户主目录，ZCode 桌面应用也是这样确定主目录的。每个工具有一个适配器，即 `src/import/adapter.ts` 中的 `ImportAdapter`，它找到这个工具的文件，并按这个工具的字段规则读取条目：`src/import/codex.ts` 用 `smol-toml` 读取 TOML，`src/import/claude-code.ts`、`src/import/kimi-code.ts`、`src/import/zcode.ts` 和 `src/import/antigravity.ts` 读取 JSON；空的 Antigravity 文件中没有服务器。适配器从条目中返回名称、URL 或命令及其参数和工作目录，以及它在来源中是否已停用，或者返回条目读不出这些内容的原因；它不读取请求头、环境变量、令牌和 OAuth 设置。`src/import/index.ts` 列出各个适配器，通过适配器读取每个文件，再把适配器返回的每个服务器转成表单会保存的草稿，或者给出不能转换的原因，所以适配器中没有表单的规则。再支持一个工具时，要给 `ImportSourceKind` 加一个值，在这个列表中加一个适配器，并在字典的 `import.source.<kind>` 下加上它的名称。随后 Host 去掉表单可以编辑的某一行已经持有的草稿：这一行的名称与草稿相同，或者凭据引用前缀相同，并且连接方式和 URL 相同，或者命令、参数和工作目录相同。这一行的请求头、环境变量、认证和开关不参与比较，因为它们在导入之后设置。Host 拦下名称已被某一行或管理器中某个服务器占用的其他草稿，以及项目目录已不存在的本地作用域命令。导入项的 id 由来源、项目和服务器名称构成。它的摘要涵盖读到的条目和它不能导入的原因，并以服务实例的一个随机密钥计算。可以导入的本地命令，其导入项带有命令行，供确认对话框列出；URL 不会离开 Host。

`importServers(picks)` 接收每个选中导入项的 `ImportPick`（它的 id 和摘要），按选中的顺序为每一项返回一个 `ImportResult`。在本服务的一次串行修改中，它重新读取文件和行，跳过摘要不同或名称已被现有的行占用的选中项，再像保存新服务器一样依次写入其余各项；某一项的写入被拒绝不会中止其余各项。更早的服务实例返回的预览，摘要全都不同，所以这样的预览不会导入任何内容，对话框会重新读取。`ImportServersController` 在对话框打开时调用 `scanImports()`，并丢弃对话框已不再等待的那次扫描的结果。导入进行期间它忽略关闭操作，因为 Host 无法中止导入；所有选中项都已导入时，它关闭对话框；所有选中项都被跳过时，它重新扫描。导入的修改之后，流会发送列表，所以区块会显示新的行。

- [bundle 补丁](cordis.patch.yml)
- [Host 源码](src/index.ts)
- [浏览器源码](src/client/index.ts)
- [测试](tests/)

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [插件页](../../client/ui-plugin-manager/README.zh.md) — 页面标签和安装对话框。
- [MCP 管理器](../../mcp/mcp-manager/README.zh.md) — 自定义区块写入的服务器行和它运行的探测。
- [配置编辑器](../../boot/config-editor/README.zh.md) — 写入 profile 补丁的行操作。
- [插件管理器](../../boot/plugin-manager/README.zh.md) — 行的开关，以及 profile 如何应用它。
- [MCP 账号](../../mcp/mcp-account/README.zh.md) — 使用 OAuth 授权的服务器的账号。
- [连接器账号界面](../../client/ui-connector-account/README.zh.md) — 显示账号区块或状态的组件工厂。

-----

<a id="model-experience"></a>
## 模型体验

间接影响来自“安装”添加的连接器 bundle、开关启用或停用的连接器 bundle，以及保存或导入的自定义 MCP 服务器：每个连接器负责自己面向模型的内容，每个已启用的自定义服务器通过 MCP 管理器提供工具，标签本身不增加工具或提示词。

#### KV Cache 效果

标签不增加模型上下文。安装连接器，或者开启、关闭连接器，会按该连接器的说明改变后续请求。添加、导入、开关或删除自定义服务器会按管理器的说明改变后续请求的工具。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 名单只包含 DSH 发布的连接器；新增连接器时，要在这里加上它的包名、文案、图标和预览。每一行的名称和简介是本包的文案，须跟随连接器自身的显示名称，没有检查比对两者。
- 每一行不显示账号连接状态，连接状态在连接器的详情页查看。选择**立即启用**后，连接器提供的账号引导显示在“已安装”标签中。
- 在本标签中开启连接器时不显示账号引导；更改需要重启才生效时，也不显示重启提示。连接器在“已安装”标签中卡片上的开关会显示这两项。本标签的开关不发送 `plugin_toggle` 分析事件。
- 安装要求连接器包已按当前 DSH 版本发布；开发构建改用 `dsh plugin add` 安装连接器。
- profile 未持有的连接器的页面显示该连接器的功能预览；连接器详情文档中的其他内容，要在安装之后的详情页查看。14 张预览副本让本包增加约 1.9 MB，每个 DSH 安装都会带上；之后每增加一个连接器再增加约 0.3 MB。
- 自定义服务器不能与已加载连接器注册的服务器同名，因为管理器拒绝同一个名称的第二次注册：以这个名称保存会被拒绝；这样的连接器与已有的自定义服务器一同加载时，两者中后注册的那个无法启动。两者的 OAuth 授权也都会保存在 `mcp-client/<名称>` 下。
- 区块按原样显示行的配置，所以组合文件中以明文而不是凭据引用保存的密钥会出现在表单中。
- 配置被 home 补丁或命令行覆盖文件覆盖的行无法保存；由这类组合层决定的开关也不会改变。
- 在没有启用热重载（HMR）的 profile 中，开关保存到 profile 补丁，下次启动时生效；标签会报告这一点，并继续显示运行中的状态。
- 服务器页面保留打开时的值：页面打开期间这一行在别处发生变化时，保存会用页面上的值替换表单所编辑的字段。
- 在标签之外做出的修改（例如手工编辑 profile 补丁）引入了无法启动的行时，Host 会应用这次修改，但不发送列表，因为 `app-boot/config-reload` 只在没有引入失败行的重新组合之后发出。已打开的标签要到下一次列表才显示这次修改。
- 行没有写凭据键的 OAuth 服务器，名称只能包含小写字母、数字和 `-`，并以字母开头，因为这时名称构成其授权的凭据键。
- 本地命令以用户权限在 Host 上运行，不经过沙箱。
- 导入只读取这五个文件：不读取仓库中的 `.mcp.json`、`.codex/config.toml`、`.kimi-code/mcp.json`、`.zcode/config.json` 或 `.agents/mcp_config.json`，不读取 Antigravity 插件中的 `mcp_config.json`，不读取 ZCode 桌面应用在 `config.json` 中没有服务器时改读的 `~/.agents/mcp.json`，也不读取这些工具获取服务器的其他来源。
- 导入复制服务器的名称和 URL，或者命令及其参数；不复制请求头、令牌、OAuth 设置和环境变量，也不读取这些工具的登录状态。需要其中某一项的服务器，要在它的页面中设置之后才能使用；没有 OAuth 的服务器连接失败时，标签中的列表不会显示。
- Claude Code 本地作用域的服务器在那里只对一个项目生效。导入后，它是 profile 的一行，对所有会话生效。
- 写在命令参数或 URL 中的密钥会按原样复制到 profile 补丁中，确认对话框也会完整显示每条选中的命令。
- 以下服务器不能导入：`type` 不是 `stdio`、`http` 或 `streamable-http` 的 Claude Code 服务器，例如 `sse` 或 `ws`；`transport` 不是 `stdio` 或 `http` 的 Kimi Code 服务器，例如 `sse`；`type` 不是 `stdio`、`http`、`remote` 或 `streamableHttp` 的 ZCode 服务器，例如 `sse`；`environment_id` 不是 `local` 的 Codex 或 Kimi Code 条目；`executor` 不是 `local` 的 Kimi Code 条目；在 Codex 应用内运行工具的 `node_repl` 和 `computer-use` 条目；以及名称已被 URL 或命令不同的某一行占用，或者被管理器中某个服务器占用的服务器。重复导入只会添加新的服务器。
- 行无法保留条目中的某个值时，条目同样被拒绝：命令、参数、工作目录或 URL 中的 `${…}` 表达式，这包括 Claude Code 从环境中展开的 `${NAME}`；或者服务器表单拒绝的名称，即超过 32 个字符，或含有字母、数字、`-` 和 `_` 之外的字符。
- 导入会丢弃条目的其他所有字段，其中有超时、Codex 和 Kimi Code 的工具允许和禁止列表，以及 Codex 的审批设置。
- `CODEX_HOME`、`CLAUDE_CONFIG_DIR`、`KIMI_CODE_HOME` 和 `HOME` 取 Host 进程继承到的值。只在运行工具的终端中导出的变量，不会传到在别处启动的 Host，Host 这时读取默认位置。
- DSH 不设置 `CLAUDE_PROJECT_DIR`，Claude Code 会为它启动的服务器设置这个变量。
- 没有写明工作目录的导入命令在 Host 的工作目录中运行，这不一定是原工具启动它时所在的目录，所以其中的相对路径可能无法解析。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
