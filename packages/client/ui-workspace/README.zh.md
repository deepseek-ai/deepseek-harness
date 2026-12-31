---
description: "dsh Web 客户端的共享 Workspace 浏览器与选择器插件：分组或扁平的会话行、编辑工作区对话框、管理操作、由 slot 组合的 Session 行 action 与目录选择。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-workspace

[English](README.md) | 中文

桌面端和 Web 交互遵循[产品采集策略](../product-analytics/README.zh.md)。

## 概述

本包让用户浏览分组或扁平的 Session 列表、为新 Session 选择 Workspace，并通过添加、编辑（名称和目录）、重排序、搜索、fork、归档和删除来管理 Workspace 与 Session。客户端插件通过 slot 列表扩展 Session 行菜单及其悬停按钮。待处理交互显示为警告点，subagent 与 side 来源的 Session 保持隐藏。处于空闲状态且未归档、其 Session 有活动定时任务的 Session 行会显示时钟标记，其悬浮卡片会列出这些任务。规范化后仍有差异的路径会保留为独立 Workspace。添加 Workspace 或目录需要组合目录选择器。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

用侧边栏浏览 Workspace 及其 Session、重排它们并新建会话。在 Session Intent 主视觉区用选择器为新会话选择 Workspace。选择器至少有两个 Workspace 时，列表上方显示**搜索工作区**输入框。用鼠标或键盘打开时，焦点会落在输入框。用触摸打开时，点按输入框即可搜索。每个搜索词都必须匹配显示名称或目录路径。名称也支持从词首开始的模糊匹配。搜索忽略大小写、全角半角和变音符。结果按名称前缀、名称子串、名称模糊匹配、路径子串排序。在输入框内按 Enter 可选中首个可用结果。删除搜索文字即可恢复完整列表。即使输入框有文字，按 Escape 也会关闭选择器。重新打开时搜索词为空。列表最多同时显示六行，滚动可查看其余条目。若有**添加工作区**操作，它固定在列表下方。同名选择器条目还会显示能区分彼此的最短路径后缀，悬停可查看完整路径。

打开的 Workspace 按列表顺序显示前面的非空白 Session，直到该 Workspace 自己的水位线，水位线初始为五。水位线会升高，以覆盖前 50 条中最后一条正在运行、有子会话正在运行、等待用户、有未读完成提醒或在主视图中打开的 Session；从搜索打开的 Session 会把水位线升高到该 Session，无论其位置。水位线是一个行数，不会自行回落，因此运行或通知结束后这些行仍保持可见；重排若把某个 Session 移到水位线之后，该 Session 会被隐藏。每次点击**展开其余**将水位线升高五条，不受 50 行限制；剩余五条或更少时显示全部；最后一批显示后，**收起**重置水位线。折叠 Workspace 会重置其水位线及其嵌套 Workspace 的水位线；重置后的水位线仍覆盖符合条件的 Session。当前选中的空白**新会话**在首条提示词落地前是水位线之外的额外行。水位线不持久化；分组树的任何卸载都会重置水位线。

未保存标题的历史会话显示本地化名称「未命名 / Untitled」，不使用目录名兜底。当前空会话仍显示「新会话」，其他空会话仍隐藏。重命名草稿使用已保存标题，无标题时留空；无标题行不提供标题复制。

会话菜单中的**标为已读／标为未读**将阅读状态保存到宿主，并同步给各前端；已归档的会话按已读处理，不提供这两项。宿主运行期间刷新浏览器会保留未读提醒，宿主重启或插件重载则会重置，可与运行状态同时出现，不表示任务成功。窗口聚焦只确认自然未读。手动未读会保留到主视图切换到该会话或主动标为已读，自动确认始终等待正文到达。同步和生命周期的限制见[会话状态](../ui-session-status/README.zh.md)。

无 hover 时，工作区操作仅在展开时显示，会话的更多按钮始终显示，搜索结果操作保持可见。工具栏的提示气泡在侧边栏外渲染，避免被抽屉动画裁切。使用粗指针时，搜索和重命名输入框采用 16px 字号；精细指针下保留紧凑字号。

<a id="workspace-folders"></a>
### 工作区及其目录

Workspace 是一组有名字的 Session，并拥有一个已保存的环境，即它的 `defaultEnvironmentId` 指向的那个。这个环境的资源就是工作区在 Host 所在机器上的各个目录；第一个是主目录，工作区的新 Session 从这里开始。这两种记录由 [Workspace 注册表](../../workspace/workspace/README.zh.md)负责，Session 可以写入哪些目录由[会话环境插件](../../session/session-environment/README.zh.md)决定。

工作区行菜单里的**编辑工作区…**打开一个对话框，其中是工作区名称和它的**目录**：每个目录一行，显示目录名和父目录，悬停时显示完整路径。Host 报告不可用的目录（不存在，或者不是文件夹）显示警告三角，并在父目录的位置显示**不可用**标签；它的**设为主目录**禁用，仍然可以移除。有多个目录时，第一个带**主目录**标记；**设为主目录**把另一个目录移到首位；只剩一个目录时移除按钮禁用。**添加文件夹**打开 `workspace.dialogs.directoryFlow` slot 的目录流，该 slot 为空时不显示；占用方离开时，打开的目录流随之关闭；同一个目录选两次只列一次。菜单项需要该 Workspace 上的 `workspace/rename`。目录的各个控件还需要 `workspace/updateEnvironment`：请求指明的是环境而不是 Workspace，所以 Host 在 `global` 资源上判定这个调用；没有这项权限时，对话框只列出目录，不带控件；Host 尚未送达工作区的环境时，只列出工作区的主目录。

**保存**只写入有变化的部分，不再询问：名称有变化时调用 `workspaces.rename`，随后目录列表有变化时调用 `workspaces.updateEnvironment(project.defaultEnvironmentId, resources)`，传入完整列表，主目录在前。环境里已有的目录保留它的资源，**添加文件夹**加入一项 `{ kind: 'dir', path }` 资源；对话框不提供种类的选择。工作区靠 id 区分，所以对话框接受与另一个工作区相同的名称，只拒绝空名称。没有改动的名称不写入。Host 拒绝保存时，对话框保持打开直到下一次编辑，并按 Host 的错误码用读者的语言说明原因：有文件夹不存在或不是文件夹、工作区已不存在，或一般的保存失败。列表里有目录带**不可用**标签时，第一种说明改为指向带标签的目录。读者可以修改列表时，列表下方有一行说明：目录的修改对该工作区的全部会话生效，已有会话从下一轮开始使用新的目录。在第一次编辑名称之前，名称栏跟随工作区名称的变化；在第一次编辑目录之前，列表跟随环境的变化。所以对话框打开期间别处做的改动会显示出来，不会被写回；编辑之后，保存写入的是编辑后的值。

Host 不监视目录，所以由对话框去问。可以调用 `workspace/checkResources` 的读者（Host 和目录的写入一样在 `global` 资源上判定它）在对话框打开、已保存的列表变化、窗口重新获得焦点时，通过 `workspaces.checkResources` 询问已保存的目录。Host 因目录拒绝保存之后，对话框询问编辑后的列表，所以在对话框里新添加的目录也会被标出；在这次保存之前不询问新添加的目录。标签跟随 `workspaces.unavailableDirectories`；没有这项权限的读者看不到标签。

空白 Session 始终留在创建它的目录里。保存让工作区换了主目录、而新会话页正显示该工作区的空白 Session 时，页面打开该工作区在新主目录下的空白 Session，并沿用被替换 Session 列出的 preset。主目录取自环境列表：保存先更新环境列表，工作区行随后才跟上。

### 重排序与视图选项

分组和平铺视图都先显示置顶 Session，再显示普通 Session。**最近更新**在各分区内严格按最近一次用户提示词或 steering（中途引导）时间降序排列，置顶时间不影响它。**手动排序**使用同一条完整 Session 序列中的相对位置，包括隐藏的归档项。返回最近更新会丢弃手动布局，再次进入手动排序时冻结当时的时间顺序。浏览器默认采用最近更新，并在重新加载后记住所选模式。

置顶把 Session 移到完整保存序列的首位，但不切换所选模式。它在手动模式下排在置顶区最前，在最近更新模式下则不一定。取消置顶不改变保存的位置。拖拽置顶行或普通行都修改同一条完整序列并选择手动模式，隐藏的归档成员始终保留。缺失的置顶成员按置顶数组顺序补到头部。在手动模式下从本浏览器发起的 fork，会保存到每个列出来源的顺序中来源的正上方：来源所在分组（或 Ungrouped）以及单列表。已经保存了该 fork 的顺序保持原位。它不继承置顶成员关系，因此置顶 Session 的 fork 会排在普通行的首位。其他新增的普通 Session（包括其他客户端发起的 fork）使用下述补齐规则。缺失的普通成员按最近更新时间追加，缺失归档项放在最后；可见置顶行仍排在普通行之前。补齐仅在内存中完成，直到一次 Session 顺序写入保存完整结果。单纯切换归档筛选既不改变保存的位置，也不改变成员关系。

当前选中的空白**新会话**保留临时首位且无法拖拽；首条提示词落地后，它成为可拖拽的普通行，在手动排序中保留该位置，在最近更新中按当前时间戳排列。折叠分组的拖拽使用目标 Session 身份，并保持来源行可见。真实 Workspace、Ungrouped 与单列表的 Session 显示顺序都保留在浏览器本地；Workspace 分组的拖拽顺序仍由 Host 持久化。

树和单列表中每个非空白、未归档的 Session 行在拖拽时还会以 `application/x-dsh-session` 携带其 Session id，无论该行能否重排。拖拽允许 `copy`，该行可重排时还允许 `move`。列表外的放置目标接受 copy 时，待定的重排会被丢弃。

### 工作区层级

选择**添加工作区**并选取目录，即可注册工作区并打开 Session。**视图选项 → 分组方式**默认为**按工作区**，将工作区作为同级分组显示。选择**按工作区树**后，每个 Workspace 会位于最近的已注册祖先之下，之后添加的 Workspace 也会自动归入。每个 Workspace 保留自己的 Session 和行操作，子 Workspace 显示在父级自己的 Session 之前。祖先默认展开，已有的折叠偏好除外。保存的折叠状态也会隐藏当前 Session；如果后代 Workspace 包含当前 Session，祖先文件夹图标仍保持高亮。各层级的高亮和点击区域保持整行同宽，仅内容缩进。拖拽 Workspace 仅重排同级项目；落在后代行上时，由最近的兼容祖先接收，因此无需先折叠父级就能将其他工作区拖到其后。选择搜索结果会展开全部祖先。分组方式和展开状态保存在当前浏览器中；切换模式会保留各 Workspace 的展开偏好，单列表视图保持平铺。

层级仅使用已注册的规范路径，不扫描项目，也不解析符号链接别名。嵌套不会改变 Session 的工作目录、日志或 Workspace 归属。删除父 Workspace 后，子 Workspace 仍保持注册，并归入下一个已注册祖先；没有祖先时显示在根层级。

在不支持悬停的设备上，展开的 Workspace 行显示菜单和新建会话按钮，已归档的搜索结果始终显示取消归档按钮。

### 搜索

搜索快捷键会先展开已关闭的侧栏，包括保留展开内容的抽屉，再聚焦搜索框。

点击视图和添加操作旁的搜索按钮后，输入框会展开并立即获得焦点，可直接输入。从折叠侧栏打开搜索时也一样。在展开的侧栏中打开或关闭搜索时，区头间距与输入框展开采用同步的 180 ms 过渡，减少动态效果模式下禁用。从折叠栏展开侧栏时，区头直接采用最终几何位置，同时保留内容淡入。折叠栏搜索会在展开侧栏前准备好输入框的打开状态，因此首个宽栏渲染就包含已展开的输入框。搜索标题即使被截断，也会在取消归档的点击区域前留出间距。非空白查询会以单一扁平结果列表替代任一浏览模式——标题、Workspace 和 Session id 经共享[文本搜索](../../util/text-search/README.zh.md)得到的匹配项会立即显示，最佳匹配在前，Host 具备会话搜索索引时，经 150 ms 防抖的 Host 搜索会以流式方式加入标题、用户提示、助手回复、思考内容与工具调用中经过排序的匹配项。每批结果到达即显示。各词均连续匹配元数据的结果优先：先是两个及以上的词按查询顺序组成短语的结果，再是各词都是完整单词的结果，比较时忽略大小写、全半角和变音符号。其后是 Host 命中，再其后是只在更长单词内部匹配的元数据结果（例如 `missing script` 匹配 `missingDescription`），最后是仅模糊匹配的结果。正文命中显示摘要，即使元数据也匹配；摘要最多换行显示两行，工具参数中的 JSON 转义序列显示为其代表的字符，匹配词会被标出。结果标题去掉开头的 Markdown 标题、引用或列表标记，其余字符原样保留。查询中的每个词在结果标题或 Workspace 名称中出现时都会被标出（不区分大小写）；会话列表尚未读到标题的内容结果，显示搜索索引中的标题。Host 没有正文索引时，侧栏保留本地结果，仅在没有本地匹配时提示搜索范围。收起侧栏会取消正文搜索和重试计时器；重新展开时恢复当前查询。Host 搜索遵循归档筛选。侧栏搜索覆盖所有 Workspace。索引建立期间，侧栏在 `searchRetryMs`（默认 2 秒）后刷新当前页，之后的间隔逐次加倍，最长 `searchRetryMaxMs`（默认 30 秒）。索引建立结束后即使有日志无法读取也停止刷新。没有命中时，列表提示没有匹配的会话。搜索或索引仍可能返回新结果时，列表末尾显示骨架行。搜索结束后不显示底部提示。`searchRetryMs` 与 `searchRetryMaxMs` 是同步到浏览器的插件 Host `Config` volatile 字段；浏览器收到这两个值之前不会刷新。每次新查询、归档筛选变化，或筛选所排除或选中的归档集合变化，都会中止前一个流并重新搜索；内容搜索失败时，已显示的匹配项保持可见，不另给警告；没有显示任何结果时，列表提示没有匹配的会话。列表先显示 20 条，滚动到底部或激活末尾的骨架行（“更多”）再显示 20 条。缓存的命中用完后，侧栏再请求最多 100 条，排除已返回的会话。刷新时保留已显示的部分结果。选择未归档结果会清空并收起搜索、打开 Session，并在当前浏览模式中将其行滚动到可见区域；分组浏览还会按需展开所属 Workspace 和完整 Session 列表。已归档结果提供取消归档操作；尝试打开时会说明限制，不清空查询，也不导航。

### 管理会话

在支持悬停的设备上，悬停 Session 行会显示操作按钮。不支持悬停时，非空 Session 保留“更多”、尾部状态图标和等待交互的状态文字，不再提供更新时间的展示入口。已置顶行在“更多”前显示取消置顶按钮，间距与 Workspace 操作按钮一致；没有取消置顶权限时保留静态置顶标记。置顶与归档仍可从“更多”菜单进入。Workspace 行仅在展开时显示操作按钮。无论设备是否支持悬停，行菜单打开期间都会保持操作区可见。

“复制 Session ID”位于 Session 行“...”菜单的标识信息组。点击后关闭菜单并直接复制完整 ID，不打开对话框。复制成功或失败通过全局提示反馈；失败时可从菜单重试。复制不会 retain 会话、加载历史或调用 Host。

Session 行内的 Rename 操作打开一个以该行显示标题预填的对话框；确认未修改的标题是有意允许的——这正是把当前自动标题钉住、不再被重新生成覆盖的手势。双击标题也会打开 Rename；对于未归档 Session，先发生的点击会打开其对话。当浏览器或桌面外壳不把激活未聚焦窗口的那次点击传递给页面时，下一次点击不会打开 Rename。Rename 使用临时 `workspaceOperation` reference，并等待首次历史打开。行内 Fork 正常读取普通冷历史。Host 报告源会话需要迁移时，应用级 Toast 提供打开该会话的操作；该操作仅导航，不重试 fork。成功的 fork 在源会话最后一个已完成轮次处创建分支，通过 Session Controller 递增继承的持久化标题，不 retain 子会话、不打开其历史，也不改变选择。Workspace 行内的 Delete 操作会打开确认框，说明保留边界；成功后该分组被移除，其 Session 则留在 Ungrouped 下。内置菜单使用结构化贡献，参见 [Session 行动作](#session-row-actions)。

对静止的 Session，Archive 不经确认对话框直接提交，并保留 Session 的记账位置。仍有工作在跑的 Session 是唯一会先询问的情形：Host 拒绝普通归档并列出这些工作，侧栏随即打开"停止并归档"对话框，按族列出——进行中的回合、运行中的子代理、后台任务、定时提醒，各带名称——并写明恢复路径；确认后请 Host 按停止按钮同样的方式停止这些工作，归档集合持久化后即完成归档，停止在后台收敛；取消则让 Session 继续运行并保持可见。视图选项以一组显式三选一控制显隐：隐藏已归档（默认项）隐藏已归档 Session，全部对话（显示已归档）将其纳入列表，仅显示已归档则隐藏普通 Session，并丢弃没有归档 Session 的 Workspace；树形分组下，被丢弃 Workspace 的子级挂到最近一个仍显示的祖先下。可见的归档行置灰，并提供无障碍说明，告知取消归档后才能打开；Rename、Fork 与取消归档仍然可用。归档成功后的提示提供"撤销"动作，并在归档行仍被隐藏时附带"筛选已归档会话"动作，后者直接把筛选切到全部对话（显示已归档）；停止并归档显示同样的提示但措辞不同，撤销只恢复 Session，不会让被停止的工作继续。归档或删除主视图中的 Session，或发现 Host 已不再存储它时，主视图会打开列出它的工作区的新建会话页；没有工作区列出它时主视图保持为空。取消归档移除归档标记，但不恢复置顶，也不改变保存的位置。列表为空时显示居中的"图标在上、文字在下"占位；仅显示已归档视图用自己的文案（暂无已归档会话），并附"查看其他会话"文字按钮，点击把筛选切回隐藏已归档。删除是 Session 菜单中归档之后的最后一项，以错误色显示，仅在 Host 的会话存储支持删除且访问权限允许 `workspace/deleteSession` 时出现；子代理和侧边会话没有行，因此该入口只删除普通 Session；其他插件的菜单通过 `uiWorkspace.requestSessionDelete` 唤起同一个确认框和提示，侧栏对话插件就以此删除侧栏对话。它询问“是否删除此会话？”；来源为 `side` 的 Session 则询问“是否删除此侧边对话？”，并说明来源主对话不受影响。点击“删除”后立即关闭。确认删除后，本窗口立即在列表、搜索和最近访问中隐藏该 Session，并把正在显示它的主视图切到其工作区的新建会话页；删除完成后其子代理和侧边对话也随之隐藏，其他窗口在 Host 移除这些 Session 时将其移除。成功，或该 Session 已在别处被删除时，显示不带撤销的“已删除”；该 Session 仍在使用中或删除因其他原因失败时，提示会说明，且该 Session 在所有窗口重新出现。

会话更新时间使用 tertiary 文本色，包括已归档行。标题宽于所在行时，静止状态以省略号裁切。把指针停在行上，标题会滚动到远端——例如 fork 递增后的标题——并在揭示时不显示省略号；指针离开后标题回到开头。

快捷键速查提供新建会话、搜索会话、添加工作区、重命名会话、分叉会话、归档会话和切换已读/未读。桌面默认使用平台的主修饰键，搜索为 Mod+K；Windows 和 macOS Web 使用[快捷键服务的平台默认值](../shortcuts/README.zh.md)；Linux Web 在用户配置前不绑定这些命令。按钮提示和会话行菜单显示当前有效绑定。点击菜单项操作该行，按快捷键操作主会话。Desktop 和 Windows/macOS Web 的重命名均使用 Mod+Alt+G，将 Mod+Shift+R 留给浏览器刷新。导航抽屉允许这些命令，其他对话框遵循命令的模态限制。重命名要求主区域正在显示非空会话，且没有其他模态对话框遮挡；切换到其他主面板后，后台保留的会话不可作为重命名目标。其他 Windows 和 macOS Desktop 绑定也可从终端输入区域和模态对话框中执行；其他环境遵循命令的区域和模态限制。搜索和重命名的打开请求归本包管理，输入草稿保留在浏览器中。目录选择或工作区接纳尚未结束时，目录选择器拒绝重复打开。分叉捕获主视图已持有并发起历史打开的会话，保留自动迁移；它使用与行菜单相同的 Host 操作选择最近已完成轮次，不读取更早的 Client 历史。没有会话或会话为空时不可用；没有已完成轮次的源会话由 Host 拒绝。快捷键分叉被拒绝时保留当前选择、显示本地化提示，并允许重试；非预期失败还会保留诊断日志。该提示共用应用级 Workspace 通知通道：只显示最新提示，移除浏览区域不会关闭它。

切换已读/未读在 macOS 的 Desktop 和 Web 中使用 Command+Shift+U，在 Windows 使用 Control+Shift+U；Linux 默认不绑定，可自行配置。快捷键操作主区域显示的非空会话，要求阅读状态已同步且具有操作权限；切换到其他主面板或打开模态对话框时不可用。菜单操作始终针对所在行。成功修改及并发导致的过期请求都不弹提示，只有保存失败时显示 toast。

### 待处理交互

Session 行渲染运行时的实时 `pendingInteraction` 分类：审批显示**等待审批**，计划审阅显示**计划待审**，普通问题显示**等待回答**。交互待处理期间，该行使用共享 warning 橙点，并以**待批准**、**计划待审**或**待回答**替换尾部更新时间；悬停详情仍保留完整状态和相对时间。待处理交互优先于共享 ongoing loading，后者优先于未读提醒。失败的轮次显示红点，其他结束的轮次（含主动取消）显示绿点。打开会话或标为已读会清除这两种提醒。标为未读不会改变标题字重或已有的待处理交互点。idle 在行内不显示点，在悬停详情中使用共享 idle 灰点。行首 seat 仅在该行的主状态为 idle 时渲染——没有待处理交互、没有自身或后代活动、也没有未查看的完成提醒——因此该处的占用方不会与行自身的状态点同时出现。归档行该格整体留空：既不显示状态点也不挂 seat，其活动状态只出现在悬浮卡片上。

### 活动 Schedule 标识

当成组的与平铺的 Session 行所对应的 Session 存在活动定时任务时，该行显示时钟标记。它是行首 `sidebar.session.row.leading` seat 的占用方，因此仅在该行主状态为 idle 时渲染，绝不与行自身的状态点同时出现；归档行该格同样留空，搜索结果没有该 seat，也不显示标记。它不是按钮，没有 Tab stop，点击其所在区域不会打开整行。标记自身的读取及其「活动」条件的确切含义由 [ui-schedule](../ui-schedule/README.zh.md) 负责。

工作区标题的右键和省略号共用本包声明的 `workspace` 右键操作对象。**编辑工作区…**（action id 为 `workspace.edit`，具有 `workspace/rename` 权限时提供）打开[编辑工作区对话框](#workspace-folders)，删除打开其确认对话框；两者在打开前都再次检查操作权限，删除还会再次检查工作区是否存在。本机目录显示由 [ui-open-in-app](../ui-open-in-app/README.zh.md) 提供。没有修改权限时仍可使用本机和插件菜单操作。打开菜单不改变展开状态或选中的会话。

会话行通过 [ui-context-menu](../ui-context-menu/README.zh.md) 在右键与省略号按钮间共享现有操作贡献。操作对象固定为被点击的会话，不改变选中状态；`sidebar.workspaces.session.menu.item` 仍是组件扩展位置。内置分组依次为置顶、重命名、分叉；复制 Session ID 和可选的本机目录显示；归档和删除，复制 Session ID 与归档之前各有一条分割线。Session Header 的更多菜单也在导出操作之后提供复制 Session ID；两个入口复制同一 id，并显示相同反馈。

-----

`ctx.uiWorkspace.openSession(target)` 会同步替换其拥有的 `mainView` reference，并让主区域返回 Conversation，而不等待 `reference.ready`，因此历史加载会显示在已经选中的 Session 视图内。目标可以是已知 Session id，也可以是持久的直接父子 subagent 地址；显式地址不要求预先加载 parent catalog。`openWorkspace(id, beforeOpen?, options?)` 仅在请求未被后续导航替代时打开工作区空白 Session；新会话与重新打开工作区打开同一个空白会话，因此会回到该空白会话中未发送的草稿。`editProject(workspaceId)` 为其他插件打开某个工作区的[编辑工作区对话框](#workspace-folders)；当前 Peer 无权重命名该工作区时不打开任何内容。`forkSession(id, onCreated?, options?)` 创建子会话，不导航，也不替代尚未完成的导航；`allowMigration` 携带调用方的迁移许可，`atSeq` 选择精确的含边界截点。可选的同步准备回调在目标被 retain 后执行，并且仅对仍有效的 Workspace 请求执行，因此过期请求不会搬移 composer 草稿。后续导航或 owner 释放会阻止晚到的 UI 提交，但不取消底层 Session 创建。

`mainView` 引用保留 `conversation` 子要素。主视图离开一个非空白、未归档的 Session 时，导航先以不带子要素的 `recentViews` 引用保留它，因此其历史仍已加载，切回时无需再请求历史，而 Conversation 组装在重新显示前停止。运行中、等待用户或完成未读的最近访问会话始终保留且不计数；其余最近访问会话最多保留 `recentViewLimit` 个（默认 10），不含主视图 Session。`recentViewLimit` 是插件 Host `Config` 的 volatile 字段，在其 `cordis.yml` 行中设置，并经 [Client Modules](../modules/README.zh.md#synced-plugin-configuration) 同步到浏览器；修改后无需刷新页面即生效，按新上限释放或保留最近访问会话，已释放的 Session 不会回来。浏览器收到值之前，所有计数的最近访问会话都会保留。超出时先释放最早离开的未置顶会话，再释放最早离开的置顶会话；被释放的最近访问会话只有在主视图再次离开该 Session 时才会回来。Session 回到主视图、被移除、归档或删除，或插件卸载时，会释放其最近访问引用。

Session 行与 Workspace 行的可用操作来自浏览器根的访问 Hook：`useWorkspaceAccess` 门控 Workspace 的新建、编辑（`workspace/rename`）、删除与排序动作，`useSessionAccess` 门控 Session 行的重命名、分叉、重排拖拽、置顶、归档与取消归档动作，以及搜索结果的恢复控件。被拒绝的动作不渲染，但每个发往 Host 的请求仍以其授权为准。编辑工作区对话框读取 `useRemoteAccess` 来判断 `workspace/updateEnvironment`，这个调用不指向任何 Workspace。Ungrouped 标题行不提供新建会话，因为它没有可在其中新建会话的后备 Workspace。启动恢复会 retain 主 reference，不改变已选面板，也不取消后续导航。归档或删除主 Session 会释放其 reference 并清除主选择。选择失败时保留当前全局面板。主视图显示子代理 Session 时，其在列表中最近的非子代理祖先行显示为选中。Session 行读取 `usePanelInfo`，在全局面板活跃时不显示 Session 选中样式；仅把焦点移到搜索框或目录选择器不会离开该面板。

导航和启动恢复通过所选 Session 的 `follow` 获取投影，不会另行刷新该 Session 或其父会话的投影；例外是恢复已保存的空白会话时先重新加载该 Session 的投影，因为列表中的值是缓存提示，Host 非正常退出后可能落后于其日志。

新会话、重新打开工作区和显式准备草稿向 Host 请求 Session 时，指明列表中第一个符合条件的空白会话。空白会话必须创建于工作区的主目录才符合条件：主目录是环境列表中该工作区环境的第一个目录；环境列表中没有该环境时，取工作区行携带的路径。指明 preset 的请求会跳过列出其他 preset 的空白会话，因此创建插件入口等 preset 流程不会接管其他 preset 的草稿；未指明 preset 的请求可以指明任何符合条件的空白会话，由 Host 切换到其默认 preset。被复用的空白会话可能沿用创建时的 preset 装配。已保存的空白会话创建于该目录时，启动恢复指明它；否则改用重新打开工作区时指明的空白会话。Host 以请求的 preset 复用该空白会话，请求未指明 preset 时使用其默认 preset；若该空白会话已开始、已离开该工作区或写锁被其他写者占用，Host 改为新建 Session；导航打开 Host 返回的 Session，不再尝试其他空白会话。带草稿选项的 `startSession`、`openWorkspace` 和 `connectWorkspace` 接受 `{ agentPreset }`，供开始前已确定 preset 的流程使用，例如创建插件入口；一次连接仅在与该工作区最近一次进行中的连接请求相同 preset 时与之合并，因此最新的请求总会到达 Host。启动恢复传入已保存空白会话日志记录的 preset，使草稿保留该 preset；当 Host 报告该 preset 不存在（`agent-preset/not-found`）或无法激活（`agent-preset/invalid`）时，启动恢复改为不带 preset 再请求一次，草稿在 Host 默认 preset 下继续。其他错误会中止请求：显式新建会话或在 hero 中选择工作区时，失败以短暂提示展示，引用 Host 的错误码和消息（例如 preset 挂载失败），非 Host 拒绝的失败则显示其自身消息；已被后续导航或 owner 销毁取代的请求不弹提示，启动恢复仍只报告到控制台。已释放的空白会话被复用时保留 slash 命令状态。后续导航会取消尚未完成的启动选择，并阻止失败的恢复在后续列表更新时重试。

Workspace 和 Session 的启动基线均就绪后，空安装环境调用 `workspaces.initializeDefault`，创建或复用其空白 Session。选中该 Session 后输入框才可编辑，不会自动提交消息。后续导航或所属上下文销毁会阻止启动流程选中其结果。不符合首次使用条件时仍可选择文件夹，不显示错误。默认工作区创建失败时显示短暂提示，引导用户通过“选择工作区”选择文件夹，直到下次启动才重试。Session 创建失败沿用普通的恢复错误处理。登记成功的工作区在 Session 创建或后续提交失败时仍然保留。

首次使用的目录名与其存储标题都是固定的，都不跟随读者语言：`workspaces.initializeDefault` 不携带任何名称，同一安装环境在切换语言后仍只有一个磁盘路径和一个存储标题。仍保留该自动标题的工作区，在本包展示它的所有位置——侧栏行及其悬浮卡片、搜索结果元信息、hero 选择器菜单、编辑工作区与删除对话框——都通过控制器的 `workspaceDisplayTitle` 显示为本地化的默认名称。编辑工作区对话框以屏幕上的标签作为初值，只有输入框的内容既不同于该标签、也不同于存储标题时才保存标题，因此对这类工作区保存未改动的名称不会写入标题，该行继续跟随语言。对话框接受与其他工作区相同的标题。

本包注入 Client `remoteAccess` 服务，并提供根作用域标准 Hook `useWorkspaceAccess(workspaceId, action)`，回答当前 Peer 能否在某个 Workspace 资源上调用 `action`，以及 `ctx.uiWorkspace.whenAccess(workspaceId, action, callback)`，在该答案为 true 期间保持回调的效果，语义同 `ctx.remoteAccess.whenAccess`；快照语义归 [`dsh-api-remote-access`](../../api/remote-access/README.zh.md#client-face)。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本包是一条组合：两个目标 slot 都由其他插件声明，因此 `apply` 使用 `slots.inject()` 在各自的声明生命周期内完成注册，并在目标 slot 的声明恢复后重新注册。

浏览器入口为每个 Session 行声明三个 root 作用域的 `list` 子 slot：`sidebar.session.row.leading`、`sidebar.session.row.trailing` 和 `sidebar.session.row.hover`。三者只接收 `sessionId`，占用方据此读取自己的数据，不建立 Session 绑定。Session 作用域的 slot 会激活并保留列表中每个 Session。

前置 slot 仅在该行主状态为 idle 时占用状态单元，归档行留空。尾部 slot 按 `order` 升序放置非交互图标，位置在时间标签之后、置顶标记之前。空白行不渲染尾部 slot；空 slot 不增加间距。悬浮 slot 仅在该行的悬浮卡片打开时挂载。

在支持悬停的设备上，鼠标移入 Session 行、通过键盘聚焦行或其操作按钮、打开行菜单，都会用操作按钮替代时间、尾部图标和置顶标记。鼠标点击不会让按钮在指针移出后仍然显示。内置 Session 和 Workspace 行操作按钮使用 24px 点击热区，通过补偿外边距保留紧凑的布局占位与图标位置。两类行均通过共享 `contextMenu.button` Factory 传入捕获的操作对象、本地化标签与 `size: 'row'`，菜单触发按钮因此使用相同的行内几何尺寸。浏览器将标准 `renderFactorySlot` 经分组及扁平列表传给行组件；每行向其手势触发器和按钮传入同一个 opener id，仅当 `ctx.contextMenus.opener` 为该 id 时才保持操作区可见并抑制悬浮卡片；从其他界面为同一 Session 或 Workspace 打开的菜单不改变该行。

Session 行可通过 Tab 聚焦，使用不带修饰键的 Enter 或空格打开；Tab 也可移到行内操作按钮，组合键则继续交由全局快捷键处理。

客户端调用方可以在 `uiWorkspace.startSession` 的第二参数中传入 `prompt`、`whenDraftExists` 与 `clearPreviousDraft`。提示词仅接受普通文字；结构化草稿由内部恢复和工作区携带流程处理。空稿直接采用提示词。目标已有文字或附件时，`whenDraftExists: 'keep'`（默认）保留原稿，`'replace'` 只用提示词替换目标 Session 的文字和内联引用、无提示词时清空，`'append'` 在原有文字之后另起段落追加提示词；附件在各种情况下都保留。只有未传 `whenDraftExists` 时，`clearPreviousDraft: true` 才等同 `'replace'`。在异步创建前捕获选项值，在导航提交前应用到准确保留的 binding。已被后续操作取代的导航不写内容；输入处于提交阻塞状态时拒绝准备并保留原选择。无论是否传入选项，都按上文所述选择并打开空白 Session，因此新会话会回到其未发送的草稿。[ui-conversation](../ui-conversation/README.zh.md) 说明输入 owner 的草稿持久化与恢复流程。

### 目录流子 slot

每个注册各自声明一个**目录流子 slot**（`single` kind：`conversation.hero.workspace.directoryFlow`／`sidebar.workspaces.directoryFlow`），`workspace.picker` Factory 声明 `workspace.picker.directoryFlow`，编辑工作区对话框条目声明 `workspace.dialogs.directoryFlow`；组合的选择器包 client half 向这四处填入其选取交互——`-native` 后端的无渲染 OS 选择器驱动，`-browse` 组合下则是应用内浏览对话框。平铺显示的**添加工作区…** 操作和对话框的**添加文件夹**仅在各自界面的 slot 被占用时渲染；slot 为空意味着该组合没有目录选择能力。侧栏的添加工作区操作保留已有空白 Session 及其草稿。本包持有触发与接纳：占用方通过 slot 的属主交互约定（`open`/`busy`/`onPicked`/`onCancel`/`onError`）每次打开上报一个所选路径，owner 通过对象层接纳它，并等待 Workspace 列表投影刷新后才选中已提交的 Workspace。Host 以 `workspace/installation-directory` 暂不创建某个目录时（该目录位于应用更新会整体替换的安装目录内），owner 显示自己的询问对话框，而不是文件夹错误对话框：**仍要添加**带上 `acceptInstallationDirectory` 重发请求，**重新选择**重新打开目录流，关闭对话框则不添加。在用户作答之前，接纳保持 busy。对话框的 slot 则把所选路径加入正在编辑的目录列表。

编辑工作区对话框是 `shell.overlay` 条目 `workspace.edit-project`，一次只响应一个请求；后来的请求会替换已打开的对话框。工作区行菜单和 `ctx.uiWorkspace.editProject` 都通过设置这个请求来打开对话框。该条目经自己注入的 hook 从 `ctx.workspaces.environments` 读取环境，不经过 root 标准 Hook。经**添加文件夹**选中的文件夹先通过 `insideInstallationDirectory` 询问 Host。位于 Host 安装目录内的文件夹在加入列表前，对话框会先显示安装目录询问对话框：**仍要添加**把它加入列表，之后的保存带上 `acceptInstallationDirectory`；**重新选择**重新打开选择器；关闭对话框则不加入。无权调用 `workspace/checkResources` 的读者改为在 Host 拒绝保存时被询问，此时以**取消**代替**重新选择**。

<a id="header-actions"></a>
### 区头 action

宽侧栏的区头紧接在**添加工作区**按钮之后渲染 root 作用域的 `sidebar.workspaces.header.action` 列表。这个列表的存在，只是为了让实验包能够提供自己添加工作区的方式，而本包无需了解它；它不构成随附某个控件的承诺，目前也没有任何正式包注册条目，因此区头与没有该列表时相同。它供以本机目录流之外的途径添加工作区的包使用，例如添加另一台机器上的文件夹。条目拥有自己的控件以及它打开的每个对话框。它在区头中只渲染一个按钮，别无其他：共享的 `Button`，内含一个 16px 的图标，带有 `aria-label`，并包在提示显示于其下方的共享 `Tooltip` 中。区头为该按钮提供与自身按钮相同的尺寸、颜色、悬停填充和焦点环。它的 owner props `WorkspaceHeaderActionOwnerProps` 包含 `busy` 和 `addWorkspace(path)`。区头的目录流打开期间，或某个目录正在被接纳期间，`busy` 为 true，条目在此期间禁用自己的按钮。`addWorkspace` 为本机上已存在的目录添加工作区，方式与区头处理所选目录时相同：创建 Workspace（该目录已是 Workspace 时则找到它），在其中打开一个新 Session，保留已有的空白 Session 及其草稿，并且在 Host 应答之前区头保持 busy。同一时间只有一个交互在添加工作区，因此在区头的目录流打开期间，或某个目录正在被接纳期间，调用会被拒绝。Workspace 已添加并且已请求其 Session 后，promise 解析为 true。对位于 Host 安装目录内的目录，区头先显示安装目录询问对话框，其中以**取消**代替**重新选择**，promise 在用户作答后才落定。它在三种情况下解析为 false：用户在该对话框中选择不添加；Host 拒绝了该目录，此时文件夹错误对话框显示这一失败，且不带**重新选择**；或者调用被拒绝且没有改变任何内容，原因是另一个交互正在进行，或侧栏的浏览区域没有渲染。它从不 reject。只有注册了条目时，区头才在一个单独的元素中渲染该列表，因此没有条目的组合保持区头的 DOM 结构不变；在没有条目渲染出内容期间，区头的布局与没有该列表时相同。展开的搜索会把这些 action 连同区头自己的按钮一起隐藏，折叠栏则不渲染它们。该列表不依赖目录流：在目录流是操作系统选择器的组合中，或在没有目录流的组合中，条目同样显示。

### 可复用的 Workspace 选择器

其他插件通过 root 作用域的 `workspace.picker` Component Factory 渲染 hero 的 Workspace 选择器，而不导入本包的组件。其调用方输入即 `ui-workspace/client` 中的 `WorkspacePickerInput` 类型，与 hero 的 owner props 相同：`open`、`anchorRef`、`selectedId`、`onPick` 与 `onClose`。调用方持有锚点控件、打开状态以及选中的含义，并在 `onPick` 中关闭菜单。每个实例列出现有 Workspace；当某个目录选择器包占用 `workspace.picker.directoryFlow` 时，还会显示**添加工作区…**，它运行该流程、调用 `workspaces.create({ path })`，并把新 Workspace 的 id 传给 `onPick`；接纳失败留在本包的文件夹错误对话框中。该定义及其子 slot 直接在 `apply` 中注册，因为它们不依赖其他声明，并随本插件一起卸载。

调用方只需每个已注册组件都会收到的标准 `renderFactorySlot` prop，以及加载该 Factory 声明的纯类型 `ui-workspace/client` import；调用方自己的注册无需为此声明任何内容。未加载 ui-workspace 时，该调用渲染其可选的 `fallback`。菜单 portal 到 document body，并相对 `anchorRef` 定位，层级高于 primitives 的 `Modal`，因此实例可以渲染在调用方的对话框内。

```tsx
import { useRef, useState } from 'react'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'

function WorkspaceField({ label, renderFactorySlot }: PropsRenderFactories & { label: string }) {
  const anchorRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [workspaceId, setWorkspaceId] = useState<WorkspaceId | undefined>(undefined)
  return (
    <>
      <button ref={anchorRef} type="button" onClick={() => { setOpen(value => !value) }}>{label}</button>
      {renderFactorySlot('workspace.picker', {
        open,
        anchorRef,
        selectedId: workspaceId,
        onPick: (picked) => {
          setOpen(false)
          setWorkspaceId(picked)
        },
        onClose: () => { setOpen(false) },
      })}
    </>
  )
}
```

<a id="session-row-actions"></a>
### Session 行 action

内置 Session 菜单动作通过 `ctx.contextMenus` 注册结构化贡献：置顶（100）、重命名（200）、已读／未读（250）、分支（300）、复制 ID（450）、归档（600）和删除（700）。本机目录定位由 ui-open-in-app 提供（500）。重命名、已读／未读、分支和归档关联已有命令 ID，以显示实时快捷键；点击仍针对捕获的 Session 调用现有业务回调。置顶和归档同时保留悬停按钮 Slot 条目。

旧 `sidebar.workspaces.session.menu.item` Slot 保留给外部 React 条目，提供 `sessionId`、`displayTitle` 和用于关闭菜单的 `useMenuOpenState`。旧条目保持彼此顺序，集中显示在归档之前；其 priority 不再替换内置数据动作。新贡献使用[菜单服务](../ui-context-menu/README.zh.md)。内置动作在菜单打开时持续响应权限和置顶／归档状态；阅读动作还会响应未读提醒和同步就绪状态。对话框与提示仍为应用级浮层。

现有通知浮层按通知 kind 分派 `workspace.toast`。各 keyed 注册注入本地化展示映射与自己的操作，只有归档通知订阅查看筛选状态。它们渲染包内的 `workspace.toast.content` Factory，所有展示共用一处 Toast primitive。现有通知状态、显示序号、最新提示替换及关闭逻辑仍共享；语言或筛选变化不会重新启动同一条提示的计时。

#### 打包客户端插件

按照 Client 依赖规则，将 `ui-workspace`、`ui-slots`、`ui-renderer`、`client-locale` 与 `ui-primitives` 声明为浏览器／类型开发依赖。纯类型的 `ui-workspace/client` import 会加载本包的 `SlotMap` 声明；缺少该 import 时，独立编译的插件不会知道这些 slot key。Component 保持模块级稳定身份；用户可见文案由贡献包自己的 locale namespace 持有。

```tsx
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  InjectFace, LocaleDictOf, PropsLocale, PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import { exportSession } from './export-session.ts'

const NS = 'acme.sessionActions'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'acme.sessionActions': 'export'
  }
}

const en: LocaleDictOf<typeof NS> = { export: 'Export {title}' }
const zh: LocaleDictOf<typeof NS> = { export: '导出 {title}' }

interface ExportRowInjected {
  exportSession: (sessionId: SessionId) => void
}

type ExportRowProps =
  PropsRuntime<'sidebar.workspaces.session.menu.item'>
  & PropsLocale<typeof NS>
  & InjectFace<ExportRowInjected>

function ExportRow({ sessionId, displayTitle, useMenuOpenState, exportSession, t }: ExportRowProps) {
  const [, setMenuOpen] = useMenuOpenState()
  return (
    <MenuItemButton separatorBefore onSelect={() => { setMenuOpen(false); exportSession(sessionId) }}>
      {t('export', { title: displayTitle })}
    </MenuItemButton>
  )
}

export const inject = ['slots', 'locale']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'acme-session-actions: dictionaries')

  // Order 500 places the row after the shipped Archive (400); `separatorBefore` opens the plugin group.
  ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
    name: 'sidebar.workspaces.session.menu.item',
    id: 'acme.export-session',
    order: 500,
    locale: NS,
    inject: (): ExportRowInjected => ({ exportSession }),
  }, ExportRow))
}
```

即使 owner 通常已经存在，也必须使用 `ctx.slots.inject()`：它等待声明，在声明折叠时移除贡献项，并在声明恢复后重新注册。注册项的 `inject` factory 可以闭包使用插件已声明的 Cordis service；Component 只接收投影后的数据和 callback。悬停按钮以同样方式注册到 `sidebar.workspaces.session.row.action`，渲染一个图标按钮。

#### 动态客户端包

动态加载的 browser half 采用同一套组件协议，能拿到哪些模块取决于它走哪条 lane。Module Loader 包（`factory(require)`，即真实 Loader/Web fixture 那种）把 `@deepseek-ai/dsh-client-ui-primitives` 当作隐式 baseline external：通过 loader 的 `require` 解析 `MenuItemButton`，不要把 primitive 列为运行时依赖或打包另一份副本，仅在源码编译需要其类型时声明开发依赖。`cordis-client-runner` 闭包（生成的 Client Slot catalog 面向的读者）无法 import 任何东西：它用 `React.createElement` 渲染自己的 `role="menuitem"` `<button>`，样式经 `styles.insert` 注入，并通过同一个 `useMenuOpenState` hook 关闭菜单，catalog 里的示例就是这个写法。

### 视图状态

Workspace 与 Session 行高均为 32px，共用 16px 前置单元和 6px 标签间距，行尾内边距为 8px。分组内 Session 行、平铺列表和搜索结果的行间距为 2px，Workspace 分组间距保持 4px。操作中心相距 28px，24px 热区之间保留 4px 间隔。内置行操作图标统一为 14px，SVG 外框之间保留 14px。时间标签的尾部外边距为 -1px，工作区区头标签的左偏移为 -1px。展开侧栏的工具栏为收起的搜索、视图和添加控件单独保留 1px 尾部内边距；区头标签与展开搜索框保留各自的对齐方式。Session 插入标记补偿两侧透明边框，不移动行内容。Session 标题与静止态时间标签之间保留 12px 间距，标题区域与第一个操作 SVG 外框之间保留 14px。

Workspace 基线就绪后，浏览器持久化的展开状态和 Session 顺序记录只保留当前 Workspace id、Ungrouped 和单列表记账。`WorkspaceView.sessionIds` 提供真实 Workspace 的成员关系，而不提供 Session 显示顺序。视图操作接收完整记账顺序，而不是筛选后的行。尚无 Session 摘要的新成员会等待摘要，已保存的位置则在摘要暂时缺失时保留。归档显隐仅在派生行时应用。置顶和拖拽写入完整顺序，普通派生不执行写入。当前选中的空白 Session 仍是一次显式位置写入；Workspace 重连时同样如此，此时保留其他已保存成员，直到基线确定成员关系。侧边栏收成窄栏或搜索替代列表主体时，排序仍保持挂载。最近更新从当前摘要派生，不读取已保存位置；时间相同时按 Session id 稳定排序。

侧边栏隐藏持久化摘要中带有 `origin: 'subagent'` 或 `origin: 'side'` 的行。主视图显示这类 Session 时，选中的行是沿 `parentId` 经过 subagent 创建者和侧栏来源到达的最近一个被列出的祖先。可见普通行的共享 ongoing loading 来自其已加载 parent 目录中正在运行的直接 child，绝不来自摘要谱系。Child 活动状态使用最新 UI status，尚无该状态时使用 Session 摘要。

行动画由 [AnimatedRows](../ui-primitives/src/client/AnimatedRows.tsx) 负责。它仅在 React 提交改变行成员或顺序时读取更新前后的位置，并使用浏览器原生位移与透明度动画。被移除的行以不可交互的副本在列表旁经过裁剪的覆盖层中淡出，不会延迟 React 卸载，也不会扩大滚动范围。初始加载、拖拽提交、展开其余会话和视图选项变化直接完成。动画组件不使用布局观察器或轮询，也不会因仅内容更新或滚动而测量位置。

Workspace 和 Session 的原生拖拽预览使用不可交互的离屏副本，在主题侧栏底色上保留行尺寸和缩进。行组件显式请求 `--dsh-sidebar-row-padding`、`--dsh-sidebar-label-gap` 和 `--dsh-sidebar-paint-inset`；预览复制这些变量的计算值，计算后的起始侧内边距则保留 Workspace 树的层级缩进。[useRowDragPreview](../ui-primitives/src/client/useRowDragPreview.ts) 在拖拽结束、替换预览或行卸载时移除副本。预览不改变原行的背景或拖放事件处理。如果浏览器拒绝自定义拖拽图片，则移除副本并继续原生拖动。

展开时，工作区浏览器最高为一个侧栏视口（`100cqh`），搜索展开时高度正好等于一个视口。工具栏保持普通布局，位于列表区域上方；列表区域是该区块自己的纵向滚动容器，因此列表行止于工具栏下沿，不会从透明工具栏下方经过。工具栏保持 36px 高，居中的搜索框展开为 32px 高，并与新会话按钮同宽。打开搜索只聚焦输入框，不滚动。搜索展开时区块保持完整高度，因此结果较少或为空时工具栏保持原位。展开时，列表区域通过 `useSectionScroller().bindScrollerRef` 绑定自身，侧栏会把视口上的滚轮滚动继续交给列表。侧栏视口仍可向下滚动时，滚动状态容器查询让列表不接受原生滚动。侧栏在绑定的滚动容器上设置 `data-sidebar-scrollbar-quiet` 时，列表区域让滑块淡出。列表区域向右延伸到距侧栏边缘 2px 处放置滚动条，并用内边距让列表行回到侧栏的左右内边距位置。

工作区浏览器依赖 ui-sidebar 为 `sidebar.workspaces` 提供的约定：插槽级 `useSectionScroller` hook；一个作为最近尺寸容器、高度等于侧栏视口的祖先，供 `100cqh` 使用；以及作为最近滚动状态容器的侧栏视口。不要在中间插入更近的尺寸容器或滚动状态容器。浏览器在侧栏视口内渲染的浮层必须使用 portal，因为该尺寸容器是 `position: fixed` 后代的包含块。工具栏带有 `data-sidebar-workspace-header`，列表区域带有 `data-sidebar-list-area`，二者是供测试和集成方定位的稳定标记。当前布局约定为 36px 工具栏，普通布局间距为零。

### 悬浮卡片

Workspace 与 Session 悬浮卡片会复制对应行被截断的值：激活 Workspace 卡片会写入其完整目录路径，激活非空白 Session 卡片则会写入其完整显示标题。临时的空白「新会话」卡片保持只读，因为其本地化标签是占位文案，并非会话内容。Session 卡片（包括空白「新会话」卡片）在标题下方显示其工作目录，POSIX 主目录前缀缩写为 `~`；Host 未报告目录或目录为空时省略该行。 Session 卡片在卡片打开期间还会在相对时间与行尾状态行之间渲染 `sidebar.session.row.hover` seat，与行自身状态无关。同一物理列表中的首张 Workspace 或 Session 卡片等待 800ms；实际显示一张后，移到该列表的其他 Workspace 或 Session 会立即替换卡片。列表与其当前活动的 portal 卡片构成一次指针交互：进入卡片阅读或复制后，移到相邻 Workspace 或 Session 仍会立即切换。指针离开两者后，共享等待在活动卡片通过原有指针宽限及关闭生命周期关闭时重置，不另设分组计时器。列表没有活动卡片时，指针离开便立即重置等待。小型操作提示与右侧悬浮卡片同时显示；置顶、归档、Workspace 新建会话及搜索结果取消归档的提示通过 portal 保持在卡片上层。悬停操作按钮（包括「更多」）保留卡片；打开「更多」菜单或开始拖拽 Session 会关闭卡片。搜索结果显示与其列表行相同的 Session 悬浮卡片，包括 `sidebar.session.row.hover` slot；未命名的结果不复制任何内容。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面覆盖侧边栏宿主、主视觉区界面与选取后端。

- [ui-sidebar](../ui-sidebar/README.zh.md)——承载 `sidebar.workspaces` 子 slot 的侧边栏外壳。
- [ui-conversation](../ui-conversation/README.zh.md)——承载 Session Intent 主视觉区选择器子 slot 的聊天界面。
- [directory-picker-native](../../host/directory-picker-native/README.zh.md)——填充目录流子 slot 的 OS 选择器后端。
- [Workspace Controller](../../api/workspace-controller/README.zh.md)——负责 Workspace、成员关系与 Workspace 分组顺序的 Host 变更和框架无关 Client 投影。

-----

客户端 `workspace/archive-notice` 瀑布为现有归档提示提供本地化的后续文本与色调。已接纳的后台操作失败时，`workspace/archive-followup-failed` 替换该提示；已宣告的后续工作未执行即结束时，`workspace/archive-followup-settled` 恢复普通提示；两者都保留撤销和归档筛选操作。「归档所有会话」只提示归档数量，随后以本次归档的 id 发出 `workspace/sessions-archived`；监听方通过 `workspace/archive-followup-failed` 按会话报告后续失败。

<a id="model-experience"></a>
## 模型体验

无。该包是浏览器端 UI 插件层，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制涵盖搜索、导航、归档、fork 放置、工作区目录和文件夹选择。

- **没有模糊内容搜索或事件深链接**：内容后端把每个词按大小写折叠后的子串匹配，加引号的词按整个短语匹配；选择结果会打开 Session，而不是匹配的事件。
- **新 Session 可能短暂出现在 Ungrouped 下**：Host 在工作区内创建 Session 时，先通告 Session，再提交工作区成员变化，两条流到达客户端的先后没有保证，因此 fork 或新会话可能在成员关系到达之前短暂列在 Ungrouped 下。fork 行也可能在本浏览器保存其位置之前，先出现在分组末尾。
- **Session 删除不可撤销**：被删除的 Session 无法恢复。浏览器持久化的视图记录保留被删 Session 的 id；id 不会复用，因此这些记录不会再被读取。删除 Workspace 注册记录不会删除 Session。
- **待处理的用户交互不会聚合到折叠的分组上**：折叠分组内正在等待的行不会点亮分组头指示，只有展开该分组后才可见。
- **树形列表键盘导航尚不完整**：Workspace 行和搜索结果行不接受 Tab 聚焦，浏览器树形列表也未实现方向键导航。
- **只能浏览工作目录**：文件树、`@` 文件引用、轮次变更和 Git 面板只显示 Session 的工作目录；[会话面板](../ui-session-panel/README.zh.md)写出 Session 创建时所在的目录，并把工作区的其余目录列在它之后，不显示其中的内容。
- **工作区的目录都在 Host 所在机器上**：编辑工作区对话框不能添加其他机器上的目录。
- **目录是否可用靠询问，不靠监视**：**不可用**标签反映 Host 最近一次的答案；对话框保持在前台期间被删除或放回的目录，要到窗口重新获得焦点或一次保存被拒绝时才更新状态。
- **新会话页换到另一个主目录后，草稿从空白开始**：保存前在页面上输入的文字留在原主目录的空白会话里，侧栏不显示这个会话；该目录再次成为主目录时，文字随之回来。
- **原生文件夹选择依赖本地 Host 载体**：在 `-native` 组合下，进程内部署或远程浏览器部署无法打开本地操作系统对话框；可远程的选取是 `-browse` 组合的应用内流程。
- **区头 action 没有折叠形态**：折叠的侧栏只显示**添加工作区**按钮，因此包为区头注册的 action 只能在宽侧栏中到达。
- **侧栏区头只有容纳一个 action 的空间**：只有一个 action 时，区头标签保持它被限制到的区头宽度的 45%。此后每多一个 action 就从标签那里占去 32px，标签缩短为省略号：在最窄的侧栏（264px）中，两个 action 旁的标签保留 76px，三个时保留 44px，四个时保留 12px，第五个 action 在区头中放不下。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
