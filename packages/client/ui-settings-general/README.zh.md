---
description: "dsh Web 客户端的设置外壳、无特定功能归属文案与持久化产品引导命名空间：「通用」分区、触发控件界面框架与引导账本投影。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-general

[English](README.md) | 中文

## 概述

使用本包可为 dsh Web 客户端提供 Settings 面板、连接恢复控件、由功能包贡献的导航，以及依次进行的首次运行引导。用户可以从侧边栏打开面板、立即重试失败的连接，并在宿主为回环浏览器提供本地配置文件时访问该文件。各功能包提供自己的设置行、分区和引导步骤；本包提供共享的界面展示和代码工作工具开关，但不添加引导文案。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

设置面板采用各页面共享的 824 × 800 布局，并受视口大小约束；212px 宽的导航栏可完整显示内置分区的英文名称。较长的页面在内容栏内部滚动；账号入口使用账号图标。面板挂载在 `#root` 之外而不是其内部，这样在文档序上更靠后的 chrome 行所声明的 macOS 窗口拖拽区不会吞掉它的控件。

浏览器视口宽度低于 768px 时，面板铺满视口，导航变为横向条带：标题与头部操作、关闭入口同处第一行，注册的分区单元在第二行横向滚动，当前分区占满其余空间。单元会在富余宽度中伸展并保有一个最小宽度，条带滚动而不截断，因此注册方的文案长度或更多的分区都不会换行或裁掉名称；选中的单元承接初始焦点，从而被带入条带的可视范围。该宽度下分区内容保留 16px 的行内边距，分隔偏好标签与其控件的 48px 间距也随之收窄。

<a id="use-this-package"></a>
## 使用本包

用户通过侧边栏底部的 Settings 控件进入外壳；功能插件通过本外壳所投影的 slot 账本贡献自己的页面与引导步骤。在展开侧边栏和收起轨道中，该控件都会把本地化的 Settings 文案作为其可访问名称。Settings 右侧浅黄色的**连接异常**操作表示浏览器离线暂停；其常驻重试图形与中文文案「连接异常，刷新重试」都指明重试动作。每次恢复尝试都显示共享 ongoing loading 加**重新连接中**，其后一至三个点每 500ms 前进一次，且每次尝试至少可见 800ms，短暂重试不会闪动。选中任一黄色状态都会立即发起重试；按压反馈留在黄色色阶内。恢复后该区域变为浅绿色的**连接成功**，从绿色药丸可见起驻留 2 秒再消失。药丸出现时淡入、移除时以 150ms 淡出，宽度随当前文案自适应。首次启动与未曾中断的健康连接保持静默。外壳注册声明 `settings.section` 的 `settings.section.view` Component Factory，并渲染模态面板、由 `settings.section` 条目构建的导航、经该 Factory 渲染且以关闭面板为 `close` 的所选页面，以及每次只挂载一个的引导步骤。

浏览器宽度低于 768px 时，挂载到 body 的面板铺满 CSS 布局视口并覆盖遮罩，不额外留出安全区边距。面板保持固定布局高度，不测量软键盘；获得焦点的控件依赖浏览器原生的视口平移来露出。

任意宽度的 Windows、Linux、macOS 桌面窗口及较宽的浏览器窗口中，设置面板使用[框架共享的浮层起点](../ui-layout/README.zh.md#window-chrome-seat)，视口边距至少为 24px。遮罩不绘制 Windows 和 Linux 顶栏区域，覆盖整个视口的模态层仍阻挡背景点击。

页面重连到运行另一个 release 的 Host 时，会弹出**服务版本变化**对话框，画出两条线：**服务**从 Host 之前的 release（灰色）指向它当前的 release，用细的绿色实线箭头连接，表示 Host 已经切换；**页面**从页面启动时的 release 指向 Host 的 release（灰色），用同样细的灰色虚线箭头连接，表示要刷新后才完成。每行两端版本号不同时显示版本号，否则显示 commit。页面不应用该 release 的任何插件更新。**刷新以加载新版本**加载它；**暂不刷新**、关闭按钮、点击遮罩和 Escape 都让页面保持自己的 release，并不再为该 Host release 提示。Host 回到页面的 release 时，对话框关闭，热更新恢复。

当分区导航超出面板可用高度时，列表独立于设置内容滚动，并保持「设置」标题固定；浏览器宽度低于 768px 时，条带以同样方式沿自身轴滚动。

在 Desktop 中，账户行更新控件显示可用版本、进度、验证、就绪和持久重试反馈。它与连接指示器共用 28px 高度、8px 圆角、14px 图标占位、4px 图文间距，以及 12px 中等字重文字和 18px 行高；更新状态的边框、填充和文字颜色独立定义。重试文字及其圆点与其他更新文案使用相同的品牌蓝色；数字下载进度不带省略号，采用等宽数字并预留三位数字及百分号的空间，使宽度保持稳定。预加载仅传递语义化阶段、版本、进度和失败类别；组件从当前 `settings` locale 解析全部可见与无障碍文案，并在应用内语言变化后同步更新。选择下载百分比会打开壳的下载状态提示，关闭提示不影响下载。选择可用更新即开始下载；安装需要独立的壳拥有的确认。侧栏收起时，其顶部展开按钮以品牌蓝色圆点显示相同状态，包括失败状态。连接反馈通常优先展示，但壳报告正在安装时，预期的后端断开不能遮盖更新状态；失败后恢复连接反馈。两个控件共用一次载体订阅；浏览器代码不能选择安装包或授权安装。[Desktop 更新](../../../apps/desktop/README.zh.md)负责发布流程。检查中、校验中和准备重启状态的悬浮提示只显示已提供的版本号；没有版本号时保留状态文案。桌面更新提示完整保留版本号及预发布后缀，不额外添加 v 或 V；错误提示与桌面升级弹窗保持一致，包括全屏切换超时后退出全屏并重试的指引。

设置的可见状态和分区选择由 shell owner store 保存。外壳将设置命令的有效绑定传给入口贡献，用于菜单键帽和 `aria-keyshortcuts`；回退按钮使用相同绑定提供悬停、键盘聚焦提示和 `aria-keyshortcuts`。设置位于最前方或没有模态弹窗时，设置命令（Desktop 为 `Mod+,`，Windows/macOS Web 为 `Mod+Alt+,`）切换设置弹窗的开关；侧栏控件打开同一弹窗。快捷键速查或其他模态弹窗位于前方时，该命令不能打开或关闭设置。长按产生的重复按键不执行操作。账号菜单打开通用设置；关闭弹窗会清空分区选择。没有指定分区就打开时，弹窗显示第一个分区，并在这次打开期间一直显示它，即使有其他分区注册到它前面也是如此，例如登录完成后出现的账号分区。引导流程可以打开指定分区。初始焦点落在导航中选中的分区；没有可用分区时落在标题上，均不绘制焦点外轮廓线。Tab 顺序中，分区按钮先于头部操作和关闭按钮。Tab 和方向键导航保留可见焦点提示。`Mod+/` 可在设置上方打开快捷键速查；`Escape` 关闭最上层弹窗，焦点返回触发该弹窗的控件。通过快捷键、Esc 或鼠标关闭后的回焦均不绘制外轮廓线。

<a id="the-general-section"></a>
### 「通用」分区

Web 与桌面端的通用设置底部显示当前发布版本，使用构建注入的 `DSH_CLIENT_VERSION` 元数据和当前语言；缺少版本元数据的局部构建不显示该行。在桌面端且每日构建尚未解锁时，连续点击五次**当前版本**会弹出风险确认对话框（初始焦点位于**取消**），确认后解锁**每日构建**选项并立即切换至 `nightly`。

「显示代码工作视图」不影响会话模式的选择。该开关控制 [ui-settings](../ui-settings/README.zh.md#use-this-package) 定义的共享偏好 `ui-settings.enabled`。Web 和桌面端均提供此开关，立即跟随已接受的变更，并在写入完成前禁用重复输入。写入失败时显示本地化的重试提示。在桌面端，通过此开关做出的变更会经可选的[产品埋点](../product-analytics/README.zh.md)服务报告携带新值的 `code_work_view_toggle`，时间戳取点击时刻。只有改变已知值、且写入后偏好等于所请求值的写入才会报告；请求当前值、原值未知、写入失败以及在其他位置修改偏好均不报告。

「通用」页面渲染 `settings.general.group` 列表，并统一提供标题、适配主题的卡片和间距。分组注册项提供唯一的 `id`、本地化的 `label`（字符串或跟随语言的函数）以及升序排列的 `order`。分组 outlet 或设置行子 outlet 为空时隐藏卡片，但不阻止后续贡献；条件渲染的空行不留下分隔线。每项功能拥有自己的设置行文案、控件和设置写入。

分组组件直接渲染设置行子 outlet 时，页面在相邻两个设置行注册项之间绘制一条分割线，并清除每个注册项最后一个 DOM 根元素自带的底线。返回 `null` 的注册项不产生分割线。插件负责同一注册项内部的布局和分割线，包括 Fragment 的多个根元素；需要自动分割线时应返回元素根节点，而不是纯文本或仅有 portal 的内容。

注册到已有分组的设置行 slot 即可选择位置：

| 分组 ID | 顺序 | 设置行 slot |
|---|---|---|
| `general` | 10 | `settings.general.item` |
| `display` | 20 | `settings.general.group.display.item` |
| `interaction` | 30 | `settings.general.group.interaction.item` |
| `notifications` | 40 | `settings.general.group.notifications.item` |
| `data` | 50 | `settings.general.group.data.item` |
| `updates` | 60 | `settings.general.group.updates.item` |

默认「常规」分组保留语言、外观、字体，以及通过 `settings.general.item` 添加的贡献。「会话偏好」依次包含会话默认权限、工作步骤的三项偏好（工作步骤展示、工作步骤收起时机和收起后显示的回复）、个性化推荐、显示代码工作视图，以及性能与用量；「交互与快捷键」包含繁忙时发送、链接打开方式和快捷键。「数据管理」包含会话日志偏好。「通知」分组在插件提供设置行前保持隐藏。设置行的 `id` 与 `order` 仅作用于所选 slot；无需 `groupId` 选项。

自定义分组通过声明合并把确切的设置行 key 加入 `SlotMap`，注册自己的组件，并在 `children` 中声明该设置行 slot 的运行时类型。组件通过 `PropsRenderSlots` 渲染子 outlet；页面提供外层标题和卡片。已有插件 `apply` 中的 `ctx`、绑定命名空间的 `t` 和模块级 `AcmeRow` 组件时，可这样注册：

```tsx ignore-check
import type { PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SettingsGeneralItemOwnerProps } from '@deepseek-ai/dsh-client-ui-settings/client'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    'settings.general.group.acme.item': {
      kind: 'list'; scope: 'root'; owner: SettingsGeneralItemOwnerProps
    }
  }
}

type AcmeItemSlot = 'settings.general.group.acme.item'

function AcmeGroup({ renderSlot }:
  PropsRuntime<'settings.general.group'> & PropsRenderSlots<AcmeItemSlot>) {
  return renderSlot('settings.general.group.acme.item', {})
}

ctx.slots.inject('settings.general.group', () => ctx.slots.register({
  name: 'settings.general.group', id: 'acme', order: 45,
  label: () => t('settings.groupTitle'),
  children: { 'settings.general.group.acme.item': { kind: 'list', scope: 'root' } },
}, AcmeGroup))

ctx.slots.inject('settings.general.group.acme.item', () => ctx.slots.register({
  name: 'settings.general.group.acme.item', id: 'acme-preference', order: 0,
}, AcmeRow))
```

`ctx.slots.inject` 等待每次声明，在声明折叠时移除其贡献，并在重新声明后恢复。卸载分组会一起移除其子声明和设置行；卸载贡献插件会移除它自己的注册项。

### 打开配置文件

在回环浏览器上，只有当宿主确认可准备好一份由提供方持有的本地文档时，外壳才渲染**打开配置文件**。该操作会在原生文本编辑器中打开该文档（macOS 上绕过浏览器文件关联）。远程浏览器从不注册这项原生打开操作，配置了公共 URL 的部署也不例外；它们的偏好通过 Host settings 服务持久化。

### 引导步骤

引导账本按升序投影，每次只挂载一个步骤。注册方持有持久化完成状态、能力就绪状态、文案、变更操作与可见包装，因此独立注册的流程无法堆叠，外壳也不会成为第二个配置事实来源。可见步骤自行持有弹窗框架与应用根节点 `inert` 生命周期。

### 从其他插件打开设置

其他 Client 插件通过 `ctx.get` 读取可选的 `settingsNavigation` 服务，调用 `open({ section })` 打开设置并切到某个 `settings.section` id；未知 id 会打开默认分区。该服务随设置外壳存在，因此当前 Peer 无权限时不存在。

访问控制：设置外壳、`settingsNavigation` 与 `settings.open` 快捷键只在当前 Peer 可以调用 `settings/describe` 时注册。owner 始终有权限。

-----

当预加载提供渠道 API 时，桌面版还会在通用设置中注册**更新渠道**，始终提供**正式版**（`stable`）和**开发版**（`develop`），`unlocked` 为 `true` 时另提供**每日构建**（`nightly`）。公开渠道切换保留有效解锁资格，只有独立的风险确认才授予新资格。重复选择当前正常渠道不会保存、提示或影响下载与待安装更新。选择其他渠道直接调用 Electron，等待期间显示所选项和加载指示；返回后按实际运行状态确定选项，失败则回滚。由 shell 持有的 toast 显示成功或简短保存失败，关闭设置后仍可见。启动配置错误使用可查看详情的十秒 toast；提示消失不会清除错误。持续的更新暂停保留在更新入口；保存失败本身不会产生暂停。普通浏览器不显示该行。文件归属和重启规则见[本地桌面设置](../../../apps/desktop/README.zh.md#local-desktop-settings)。

<a id="understand-the-implementation"></a>
## 理解实现

外壳声明 settings.launcher，供账号功能提供侧边栏菜单，并以设置按钮作为回退。入口接收 settingsOpen，其 false→true 边沿代表一次进入设置页，因此注册方在每次进入时执行一次，而不是在同一次打开中的每次重渲染执行。关闭对话框后，焦点返回当前入口。侧栏展开时，回退按钮采用导航行的紧凑图文对齐及内缩悬停底色。贡献入口自行拥有内缩；外壳保持行宽占满可用空间，状态指示器的尾侧边缘不随账号状态移动。折叠轨道保留居中的 36 × 36 px 控件。 入口可以向 openSettings 传入分区 ID，直接打开对应分区；未传 ID 时使用默认分区。外壳还声明 settings.notice，并在入口行上方零高度的满宽行中渲染它，其内容浮在侧栏列表之上，因此入口旁的状态指示器不会挤压其内容；折叠轨道隐藏该行但不卸载它。

<details>
<summary>实现细节——点击展开</summary>

外壳拥有界面框架与投影，并提供代码工作工具行与当前版本行；功能注册方拥有其余内容与文案。面板的四个座位——标题、头部、导航、分区——是它的直接子节点并按网格落位，因此同一棵标记树同时服务桌面导航栏与移动端条带。

### 账本投影

导航是 `settings.section` 账本的投影；导航 label 可以是跟随语言的 thunk，经 `resolveSlotLabel` 解析，并在分区账本更新或 locale revision 变化时重新渲染（`ctx.get('locale')` 可选读取，无硬 locale 依赖）。每行渲染匹配的 `settings.section.icon` 贡献；没有贡献时，已知内置分区使用各自的图标，其他 id 使用设置齿轮。引导账本按升序投影；当前注册方会收到该条目的 id、`complete()` 与 `openSection(id)` 回调，完成或跳过当前步骤后，所有权转交给下一项。

「通用」页面按注册的 `order` 投影 `settings.general.group` 获选条目，并在分组账本或语言变化时解析标题。分组组件拥有自己的子 outlet；页面不按设置行 ID 分类，也不导入功能控件。

### 连接恢复

外壳是明确的恢复功能消费方，因此直接注入 Connection，而不把生命周期控制放进 `ctx.remote`。它的私有 hooks compartment 绑定 `ctx.connection.state`，组件只接收选出的状态与调用 `ctx.connection.reconnect()` 的注入回调。`ConnectionIndicator` 拥有内联展示并从 `settings` locale namespace 接收全部可见与无障碍文案；连接中状态的 800ms 最短可见驻留与 2 秒恢复确认计时器归外壳所有；恢复计时从驻留结束、恢复药丸实际可见时开始。

### Host release 变化

`shell.overlay` 条目 `host-release-change` 在其 hooks compartment 中绑定 `ctx.modules.entries.releaseChange`，并接收两个回调：一个调用 `ctx.modules.entries.dismissRelease()`，另一个刷新页面。release 身份是 Host 数据，按原样显示；哪个 release 算当前由 [Client Modules](../modules/README.zh.md#host-release-changes) 决定。

### 文档可用性

在 loopback 页面上，Client 通过 `settings/describe` 加载提供方的 `hasDocument` 能力，且只有在 Host 确认可准备好一份由提供方持有的本地文档时才渲染**打开配置文件**操作。该操作调用无路径参数且经浏览器认证的 `settings/openSettingsDocument` Remote；Host 会再次解析提供方路径、在文档缺失时将其创建出来，并交给原生文本编辑器（macOS 上使用 `open -t`，绕过浏览器文件关联；Linux 和 Windows 上使用桌面文件关联；WSL 上经 `wslpath -w` 转换后使用 Windows 文件关联）。打开失败时该操作仍可使用，并渲染本地化错误。临时读取失败或 Host 拓扑变化后，重新打开对话框或重新连接会刷新可用性。非 loopback 页面通过 Client 策略拦下该原生操作。

### 宿主端

宿主端在 `ui-settings-general` 条目的 Config 中把 `welcomeNoticeVersion` 声明为 volatile 字段。`ui-settings-models` 提供的欢迎步骤通过既有公开 settings 边界读写其中的 `welcomeNoticeVersion`；外壳本身仍不持有产品策略。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面覆盖设置界面家族与组合模型。

- [ui-settings](../ui-settings/README.zh.md)——本外壳所依赖 slot 类型与 scope 服务所在的领域底座。
- [ui-sidebar](../ui-sidebar/README.zh.md)——承载 `sidebar.settings` 席位的侧边栏外壳。
- [ui-settings-models](../ui-settings-models/README.zh.md)——贡献 DeepSeek 引导步骤的功能包。
- [settings](../../settings/README.zh.md)——持久化用户设置 seam 及其文件提供方。
- [Web Client Slots](../../../docs/subsystems/slots.zh.md)——账本背后的组合模型。

-----

<a id="model-experience"></a>
## 模型体验

无。该包是浏览器端 UI 插件层，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明外壳自身提供什么、功能包必须提供什么；它们是当前包约束。

- **移动端软键盘仍需设备验证** — 浏览器回归覆盖布局与焦点，但尚未验证原生 Safari 的键盘平移和安装态 PWA 行为。
- **额外的通用设置行需要相应功能插件**：外壳提供代码工作工具与当前版本；功能插件提供其他偏好。
- **Windows 顶栏徽标的气泡仍向右展开**：`DesktopUpdateBadge` 占用顶栏的 `sidebar.toggle.badge` 且请求 `side="right"`，侧栏收起时其气泡会被 Desktop 菜单文字遮挡；侧栏开关与新建会话的气泡则改在顶栏下方展开（#4688）。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
