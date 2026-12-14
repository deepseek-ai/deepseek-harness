# Agent Note：目录选择器两种前端常驻注册，后端种类经启动期页面全局量通告

Status: implemented
Archived: 2026-12-13

[English](2026-12-03-directory-picker-surfaces-and-boot-advertisement.md) | 中文

## 问题

[自适应目录选择器](../../archived/feature/2026-07-29-directory-picker-adaptive-default.md)原先是一个只有 Host 面的选择插件：它在启动时解析出后端，再把这一个后端连同它的浏览器半部作为运行时 Loader 条目一起挂载。于是浏览器代码只为 Host 恰好解析到的那一种后端存在：未被选中的交互既不会被下发也不会注册；后端挂载失败会把刚建好的浏览器条目一并回滚；浏览器也无法按自己实际能触达的能力选择交互。

`ui-workspace` 声明的三个 `directory-flow` slot 共用同一份 owner 会话（`DirectoryFlowOwnerProps`），每个 slot 恰好一个占用者。要让两种交互同时可用，必须把原先被成对挂载揉在一起的三件事拆开：浏览器里注册哪几种交互代码（永远两种都注册）、本次启动 Host 服务哪一种交互（只有一种，由 Host 事实决定）、谁去填 slot（一个同时知道前两个答案的选择器）。

## 决定

### 两个客户端 surface 永远是已注册的 Factory 提供者

`ui-directory-picker-browse` 与 `ui-directory-picker-native` 是 web-app 浏览器名册里的静态行。它们的 client 半部不再向 directory-flow slot 注册任何东西，每个包只通过 `ctx.slots.registerFactory()` 安装一个具名 [Component Factory](../../../../docs/subsystems/slots.zh.md) 定义，别的什么都不做：

| 包 | Factory 名 | 定义 | 入参 props |
|---|---|---|---|
| `dsh-client-ui-directory-picker-browse` | `directory.browser.web` | 驱动 `list`/`createDirectory` 的应用内目录对话框 | `DirectoryFlowOwnerProps` |
| `dsh-client-ui-directory-picker-native` | `directory.browser.native` | 桌面桥或 Host OS chooser 的无渲染驱动器 | `DirectoryFlowOwnerProps` |

两个定义都随各自插件的 fiber 存活，与是否挂载了后端、是否有 occurrence 渲染它们无关。native 定义保留原有的访问闸门：`ctx.remoteAccess.whenAccess('directoryPicker/pick', …)` 只在当前 Peer 可以调用拾取时注册它。每个包在 `SlotFactoryMap` 里声明自己的 Factory；其他包只用 `import type` 读取该声明，绝不运行时 import surface 的值。

### `directory-picker-auto` 变成双面包，Host 面只挂后端

包名与 Loader 行都保持不变。`src/index.ts` 是 Host 面，`src/client/index.ts` 是通过包清单 `dsh.client` 声明的浏览器面；两者从同一棵源码树编译，使用分离的 Host 与 Client 编译叶配置，以及一份 `clientBundle(…, { hostPhase: true })` 构建配置。Host 面不再挂载任何 client 条目，也不再导出 surface 包映射。

启动决策本身不变：`resolveDirectoryPickerBackend` 对 Host 事实只采样一次，任何含糊情况都归为 `browse`。Host 面只读取 Host 事实；不存在用于选择交互的 Config 字段或其他运行期覆盖。测试和部署通过安排所需交互对应的 Host 事实来选中它。Host 面只把一个后端作为普通的内存 Loader 条目挂载，并且只负责这一个条目的卸载。每次激活采样一次：这些都是启动事实，不同环境意味着新的 Host 进程；Host 面被 Loader 重启时会重新采样，而已打开的页面保留自己启动时收到的通告。

### 启动期通告是一个页面全局量，不是 Remote 调用

Host 面注册一个 `webserver/index-inject` 监听器，为每个渲染出的 index 页面追加一条结构化行：

```ts
const advertisement = { kind: 'global', name: '__DSH_DIRECTORY_PICKER_BACKEND__', value: { kind: 'native' } }
```

键名与值类型由两个面共享的 `packages/host/directory-picker-auto/src/advertisement.ts` 拥有。`__DSH_DIRECTORY_PICKER__` 已经是桌面 preload 的目录选择桥对象，因此通告绝不能使用这个名称。该值是在激活时依据启动事实计算出的启动决策，可 JSON 序列化，不携带任何文件系统数据。它和 `__DSH_BOOT__`、`__DSH_REMOTE_ACCESS__` 一样随页面到达，所以浏览器半部在插件激活时同步读取它，启动时序与之前完全相同：没有请求、没有 Promise、没有中间等待态。

`workspace-controller`、它的 `DirectoryPickerController` 以及生成的 `ctx.remote.directoryPicker` 命名空间一律不动。实际操作动词仍是 wire 上唯一的目录选择流量。

### 浏览器半部在激活时选择，并通过一个统一 Factory 填坑

`packages/host/directory-picker-auto/src/client/index.ts` 在 `slots` 与 `remoteAccess` 就绪后激活。它同步读取通告全局量，把 `browse → directory.browser.web`、`native → directory.browser.native`，并把全局量缺席或未知 kind 视为"没有可用交互"：什么都不注册，三个 slot 保持为空，工作区界面因此不显示添加入口。

当 kind 有映射时，浏览器半部在自己的 fiber 上安装两类 effect。browse 与它的 provider 定义一直以来的做法相同，无条件安装。native 只在 `ctx.remoteAccess.whenAccess('directoryPicker/pick', …)` 允许当前 Peer 使用拾取时（owner 恒为允许）安装，与它的 provider 定义遵循同一闸门：

1. 注册统一 Factory `directory.browser`。它的定义是一个无渲染的路由器：接收同样的 `DirectoryFlowOwnerProps` 入参，把每个 occurrence 经 `renderFactorySlot(被选中的 provider, owner, { fallback: null })` 转发出去。选择结果作为定义的 `inject` face（`{ surface }`）传递；定义名里不含任何后端词汇。
2. 对 `conversation.hero.workspace.directoryFlow`、`sidebar.workspaces.directoryFlow`、`workspace.picker.directoryFlow` 各调用一次 `ctx.slots.inject(hole, () => ctx.slots.register({ name: hole }, DirectoryFlowOutlet))`。`DirectoryFlowOutlet` 是只认识统一名的普通占用组件，内部渲染 `renderFactorySlot('directory.browser', owner, { fallback: null })`。

访问行为按 provider 各自保持不变：browse 对所有 Peer 占用 slot，native 仍对无权拾取的 Peer 隐藏。三个 slot 仍是普通 `single` 槽，因此 `ui-workspace` 照旧派生占用状态并显示添加入口，第三方也仍可贡献自己的占用组件。

## 生命周期与失败行为

| 情形 | 结果 |
|---|---|
| 通告 `browse`、provider 定义存活、任意 Peer | 无条件注册统一定义，三个 slot 被占用，每次 occurrence 打开应用内对话框 |
| 通告 `native`、provider 定义存活、拾取访问被允许 | 注册统一定义，三个 slot 被占用，每次 occurrence 驱动 native chooser |
| 全局量缺席或未知 kind | 什么都不注册；slot 为空；两个 provider 定义仍然保持注册 |
| 通告 `native`、拾取访问被拒 | 浏览器半部与 native provider 都不安装任何东西；slot 为空，browse provider 定义仍保持注册 |
| auto 浏览器半部卸载或被替换 | 统一 Factory 定义与全部占用注册随其 fiber 一并撤销 |
| 选中的 provider 定义被卸载或重新注册（surface HMR） | 渲染器的嵌套 occurrence 本来就订阅定义版本：缺席期间渲染 `null`，重新注册后自动恢复；占用状态不受影响。provider 因 native 访问撤回而暂时隐藏时渲染为空 |
| 组合里漏掉了某个 surface 包 | 通告照常到达、slot 照常被占用，但嵌套 occurrence 没有东西可渲染。不改渲染器就没有公开的 SlotRegistry API 能查询定义是否存活，所以这是由静态名册及其测试兜住的静默组合故障 |

## 本变更有意不改动的部分

`ui-renderer`、`ui-slots`、`ui-workspace`、`workspace-controller`，以及 seam 与后端包 `dsh-host-directory-picker`、`-native`、`-browse` 全部不动。没有新增任何渲染器原语（例如定义存活钩子）：统一 Factory 恰好在选择器接受通告时存在，其余能力嵌套的 `renderFactorySlot` 已经提供。

## 考虑过的替代方案

**继续让 auto 成对挂载选中的 Host/client。** 这正是促成变更的现状；它让浏览器注册成为 Host 解析结果与后端挂载成功的函数。

**给渲染器增加 `ctx.slots.injectFactory(name, cb)`。** 它能让占用严格绑定到选中 provider 定义是否存活。但由选择器注册的统一 Factory 已经把可用性限定在"通告可用"这一条件内，而组合又保证两个 provider 都在，为一个框架级公共接口的扩张换来的收益很小。已撤回。

**通过 auto 包上的 Typert Remote（`directoryPickerAuto/state`）通告，或给 `DirectoryPickerController` 加 `describe()`。** 两者都能工作，但都会增加 wire 面；对 auto 包而言还要为一个枚举引入整套 Host/Client 生成产物。挂在 `workspace-controller` 上则会让 API 控制器承载一个组合事实；由功能包自有的 Remote 则要在启动时多发一次请求，而页面全局量本来就随页面到达。否决。

**用同步的 volatile 插件 Config。** Client Modules 同步的是已配置的 volatile Config 字段，而不是插件在激活期间自行决定的运行时状态。否决。

**surface 自行占坑、选择器用更高优先级遮蔽。** 未被选中的交互也会让占用状态为真，未知 kind 无法隐藏入口，两个所有者还会在 HMR 期间竞争。否决。

**让 `ui-workspace` 直接渲染统一 Factory 并去掉普通 slot。** 这会破坏已发布的 slot 契约、依赖占用的添加入口以及第三方占用者，却没有任何收益。否决。

## 影响

两种交互的浏览器 bundle（含 browse 的字典）现在会在每个 web-app 页面加载；这是无条件注册两种实现的代价。换来的是浏览器代码的组合不再依赖运行时 Loader 挂载，由浏览器自己决定哪个已注册交互填入工作区流程，并且没有任何控制器、渲染器或工作区包需要了解自适应选择器。直接组合后端行仍然服务于只依赖 `ctx.directoryPicker` 的 Host-only 消费者，只是不再带来浏览器面；自适应交互没有配置层覆盖入口。将来的按客户端策略只需改变选择器转发到的 Factory 名，既不需要动任一 provider，也只需在通告值上追加字段而不改变通告契约本身。
