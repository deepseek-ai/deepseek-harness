---
description: "Web GUI 的权限预设界面：通用设置中的默认行与切换当前会话的 /permission 选择器；供权限策略的用户与维护者阅读。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-permission-presets

[English](README.md) | 中文

## 概述

为当前 Web 会话或未来会话选择权限预设。通用设置行只更改之后创建会话所用的默认值；composer 与 `/permission` 选择器切换当前会话。内置预设与插件贡献的模式都通过 `ctx.permissionModes` 声明标签、徽标、图标与确认文案。需要确认的模式在所有可见选择器中共用同一个确认宿主、位于正文与勾选框之间的 `permission.confirmation.content` 键控插槽以及持久化在宿主的“下次不再提醒”设置（`permission.skipConfirmations`）；完整的 `/permission <preset>` 命令直接执行。宿主通过 Session 投影确认每次变更。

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

将本插件与 settings、commands 和 conversation 包一同挂载。通用设置获得未来默认值行；composer 获得 `conversation.input.permission` 控件，裸 `/permission` 打开 slash 选择器。当前会话控件同时要求 Session 投影和完整目录快照。不提供权限功能的装配既不公开当前会话控件，也不公开设置行。

窄屏浏览器设置中，默认权限标签与控件的间距缩小；Windows 和 macOS 桌面窗口保留标准间距。

### 选择器

选中即提交 `/permission <preset>` 命令行。带参形式（直接键入 `/permission <preset>`）仍直接切换；装饰只替换裸调用。内置预设（`read-only`、`workspace-write`、`danger-full-access`）通过 `ctx.permissionModes` 注册；额外模式（如 `@deepseek-ai/dsh-experimental-auto-review/client` 提供的 `auto`）通过同一注册表宣告自身的本地化标签、可选徽标、描述、图标与确认文案。宿主目录标记为 `requiresConfirmation` 的模式（Auto）在有注册提供其警示文案之前，在 composer 菜单和设置行中保持禁用，并且不出现在 slash 选择器中。显式 host 标签保持原样，未注册的 kebab-case 名称渲染为 Title Case。选中后的 composer 控件显示模式，不展示徽标。`custom` 只是显示状态，绝非目标。Composer 入口使用 16px Medium 权限图标，描边固定为 1.3px；普通菜单行保留 14px Regular 图标，描边固定为 1px。入口与菜单文本相对各自对齐的表面左边缘，共享 32px 起点。

实时目录撤销某个预设时，composer 关闭对应的待确认对话框，并用 Session 的当前值替代已不可用的乐观选择。被锁定的 composer 只关闭自身 Session 的确认对话框。每次目录失效（无 payload 的通知或连接代际变更）会关闭已打开的 slash 选择器或其确认对话框，不消费草稿；而发布某个 picker 正在等待的读取结果时，该 picker 保持打开并保留失败与重试状态；重新打开时读取当前目录。已经提交的命令在响应结束前继续保持忙碌状态。

### 设置行

该行从宿主目录的 `defaultOptions` 推导选项（包括存活时动态注册的模式如 `auto`），通过 `ctx.permissionModes` 解析标签与徽标，经由共享确认宿主拦截需要确认的模式，并写入一条设置变更操作。已保存的默认值不在可选项中时，该行显示目录自身的默认值，选择这个值会将其保存。该值只在之后创建会话时生效；改变它绝不会切换或改写当前会话。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

插件提供 `ctx.permissionModes`（`PermissionModeRegistry`），让内置模式和外部插件注册展示字段（`label`、`badge`、`description`、`icons`、`confirmation`、`defaultConfirmation`），从而不让本包耦合实验插件。每次渲染和确认时，都会以宿主目录选项调用各注册，其字段覆盖宿主的名称与描述。唯一的 `PermissionConfirmationHost` 挂载在 `shell.overlay`，为 composer、`/permission` 与通用设置选择渲染共享的 `RiskConfirmation` 弹窗，在风险说明与同意勾选框之间提供按预设 id 键控的 `permission.confirmation.content` 插槽，并在设置文档可写时提供不再提醒勾选框。`PermissionConfirmationController.ask()` 把每次切换解析为一个答复；目录未提供的预设，以及没有已注册文案的 `requiresConfirmation` 模式，都会被拒绝。当前会话界面通过 `remote.settings.mutate` 把不再提醒保存到 `permission.skipConfirmations`。镜像的跳过列表会在连接代际变化时清空，并忽略刷新失败的设置视图，因此另一个 Host 不会继承上一个 Host 的跳过列表。通用设置行经 `ctx.configForms` 读取 `permission` 设置描述符并带乐观并发 revision 写入 `defaultPreset`（勾选不再提醒时在同一条设置变更中合并写入 `skipConfirmations`）；当前会话界面装饰 `/permission`（通过 `ctx.commandUi.decorate` 的 `confirm` 门控接入共享弹窗，使取消或关闭保留草稿且提交失败可见）并在 `conversation.input.permission` 挂载 `PermissionSelect`。一个进程级目录在首次 Remote 读取前订阅无 payload 的目录通知，只发布当前连接代际的最新完整成功快照；目录重置、预设移除或模式注销都会拒绝已打开的确认弹窗。卸载插件会关闭已打开的 slash 选择器并拒绝其确认弹窗。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

需要了解权限界面以外的内容时，请阅读以下页面。这些页面从浏览器界面进一步介绍宿主策略与命令外壳。

- [dsh-permission-presets](../../interaction/permission-presets/README.zh.md)——这些界面写入的宿主侧权限预设策略。
- [ui-commands](../ui-commands/README.zh.md)——`/permission` 装饰注册进的 popupSelect 外壳。
- [ui-conversation](../ui-conversation/README.zh.md)——把这份共享目录与 Session 当前值合并的 composer seat。
- [客户端包映射](../README.zh.md)——相邻的浏览器 UI 包。

-----

<a id="model-experience"></a>
## 模型体验

间接影响。它的两个界面写入权限事实：设置行使未来会话带着全量值旋钮事件启动，而 `/permission` 选择器追加选中的当前会话预设。沙箱与审批消费方各自解析自己的旋钮事件；选择 `auto` 还会启用宿主 Auto integration，其审查模型对每次模型响应的工具调用一并作出判断。

#### KV Cache 影响

无直接失效；请求前缀的变化由旋钮消费方自行承担。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制界定了当前权限界面。它们是当前包约束，不是通用策略对比或任务积压。

- **设置行仅限 Web**——非 Web 客户端仍可经 `/permission` 切换当前会话，但不会获得这项浏览器贡献。
- **显式斜杠参数跳过确认**——只有通过可见选择器选择时才显示风险确认；显式键入 `/permission <preset>` 已经构成明确同意。
- **预设描述来自宿主**——除非模式自身注册了本地化描述，否则本地化的内置标签旁边可能显示另一种语言编写的描述。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
