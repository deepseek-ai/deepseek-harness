# Agent Note: 客户端壳分层与动态包边界

Status: implemented
Archived: 2026-12-13

[English](2026-08-15-client-shells-and-dynamic-packages.md) | 中文

> [Client 插件装载模型](2026-07-23-client-plugin-loading-model.zh.md)负责模块到达、Cordis 生命周期和 HMR。本 Note 负责包归属、构建 face、共享模块请求及 npm 依赖声明；这些决定取代装载 Note 中较早的包分类和 import 边规则。[React 运行时 row Note](2026-11-28-react-runtime-as-a-client-row.zh.md) 取代本 Note 的两项决定：React、React DOM 和 TanStack Virtual 由 `ui-react` row 提供，而不是由外壳提供；模块请求还有第三种提供方，即 `immediately` row 的入口登记所提供的 id。

## Problem

Client npm 依赖区段描述安装和开发关系，但不能可靠描述 bundle 内容。把 `dependencies`、`peerDependencies` 或 `devDependencies` 当作隐式 bundler 指令，可能内联本应共享的 React 或 workspace 身份，也可能让构建后的库携带未解析子 import，却没有交给预期的宿主组装。

浏览器应用还包含不同角色：HTML/Vite 编译入口、不依赖框架的 Cordis 启动内核、静态装配库，以及由 Loader 治理的插件。HTML 提前执行属于到达策略，不定义包类别。Modules 必须先于 Vite 主模块到达，同时继续使用普通 `lib/client.js` 产物和动态图 row。

共享 UI 库仍向大量消费者暴露同步 TypeScript 与 React 实体。在这些实体进入 service 或 slot 前，形式上把库改为动态 entry 只会保留实体耦合，并模糊外壳必须共享的模块身份。

## Decision

### 分层与构建形态

| 层 | 成员 | 职责 | 构建与加载形态 |
| --- | --- | --- | --- |
| Web 编译壳 | `apps/web` | 拥有 `index.html`、Vite 配置、dist chunk 和静态资源 | 从已构建 package export 组装最终浏览器产物 |
| 启动内核 | `packages/client/web` | 拥有纯 DOM 启动页、模块系统接线、Cordis settle 和 renderer handoff | `clientShell` ESM 入口；无 `dsh.client` row |
| 外壳预置模块 | Cordis 和 Zod | 提供共享模块身份 | 由 Vite 打包并预置进模块表；不是 Loader entry |
| 静态装配库 | `client-store` | 提供共享模块身份和直接实体 API | Manifest `lib/index.js`，共享 import 由 Vite 组装，并预置进模块表；不是 Loader entry |
| 模块自举包 | `packages/client/modules` | 提供 client 模块表及其 Cordis wrapper | 带一个普通 `lib/client.js` 的动态包；host 提前送达其 factory |
| 动态 client 包 | connection、`ui-renderer`、主题、功能插件，以及 `ui-react`、`ui-slots`、`ui-primitives`、`ui-dockkit` | 通过 Cordis service、slot 和 effect 参与应用；`ui-react` 向模块表提供 React、React DOM 和 TanStack Virtual，后三个包的 `/client` 实体导出是会逐步缩减的历史例外 | 声明 `dsh.client`，产出自注册 `lib/client.js`，并保留 host graph entry |

`packages/client/web` 把 Cordis 保持为 matching peer 与开发依赖，并把 modules 和 `client-store` 作为开发期编译输入。`apps/web` 消费已构建 package export，不通过 alias 读取 workspace 源码。

`staticLinked` 预设把 `lib/index.js` 输出为普通 ESM，保留所有裸 import 与动态 import 交给 Vite 解析、去重和拆分，并增加一个导出 `__$dsh_client_module_manifest`，其 factory 返回库自身的导出。让 factory 推迟执行库本体并没有实际收益：第三方 import 在模块加载时已经求值，外壳也在启动时登记这些库。CSS import 成为延迟求值的元信息资源。[模块元信息决定](2026-11-05-client-module-metadata.zh.md)定义资源所有权；静态库不采用动态插件的私有依赖打包策略。`client-store` 使用该预设。

### 共享模块请求

动态浏览器 bundle 会隐式 external 统一基座（[共享模块表](../../../../packages/client/web/README.zh.md#the-shared-module-table)）：外壳播种的 Cordis、Zod 和 `client-store`，`immediately` row `ui-react` 提供的 React、React DOM 和 TanStack Virtual，以及 `immediately` row 先于其他插件登记的 `ui-slots`、`ui-primitives`、`ui-dockkit`；`PRELOADED_CLIENT_EXTERNALS` 则为必须先于 shell 启动到达的动态身份预留，当前为空。包只在精确请求基座外实体时使用 `dsh.client.external`。纯类型 import 会被擦除，不产生请求；基座外的第三方实现库保留为 bundle 私有内容。共享第三方库使用其提供方声明的版本，不为单个插件协商版本；只有测量确认外壳与随包插件 bundle 的总体积减少，才将库纳入基座。

请求有三种提供方：

1. 请求所命名的 dynamic package row；末尾 `/client` 会别名到该 package row。
2. 外壳静态模块表中的精确 key。
3. `immediately` row 的入口登记所提供的精确 id（[React 运行时 row Note](2026-11-28-react-runtime-as-a-client-row.zh.md)）。

不存在 `dsh.client.provide` manifest 字段，也不存在通用别名机制。包只能通过其 bundle 入口登记的 `provides` 字段应答自身之外的模块 id；模块系统只接受 `immediately` row 的这一字段，目前只有 `ui-react` 使用。Cordis service provide 与此相互独立。图组合会拒绝畸形或缺失请求、自请求和同步请求环，并把动态提供方排在消费者之前。`ClientModuleSystem.import()` 与 `prefetch()` 会在消费者能够物化前递归登记这些动态提供方的 factory，因此网络时序无法破坏同步请求图。

### Parser 预载与 React 移交

Modules Node 半按以下顺序向实际返回的 HTML 注入启动协议：

1. 以 queue 模式安装 `window.__ModuleLoader__`，包含 `pendingQueue`、`load()` 与 `create()`。
2. 开始预加载所有带 revision 的 application combo URL，其中包含 modules 之外的 row。
3. 执行所有阻塞式 bootstrap combo URL；当前其中包含普通的 modules factory registration。
4. 赋值 `window.__DSH_BOOT__`，其中包含全部调度描述及每个 row 的单资源 HMR combo URL。
5. 执行 Vite 主模块。

Bootstrap combo 当前只登记 modules factory。启动内核把原始图与外壳 seed 传给 `__ModuleLoader__.create()`。Facade 移除 modules registration，用拒绝全部 external 的 `require` 函数将其物化，再调用其 `createClientModuleSystem` 导出。Modules bundle 解析图、构造并返回 `ClientModuleSystem`、把自身 exports 缓存为 modules row，并把同一 facade 切换到 live 模式。内核把该实例装成自身 Loader 的 `internal`，modules 插件从这里读取并提供 `ctx.modules`。因此 modules client face 保持零 external 的自举要求，也没有模块级系统身份。

Host 发布 graph 与 combo descriptor 时不会拼接响应 body。每个脚本 URL 共用一个惰性 Promise，在首次 `GET` 时拼接捕获的 bundle 字节并追加对应的 map URL；每个 map URL 使用另一个惰性 Promise，只在首次 `GET` 时读取并组合 source map。`HEAD` 不触发任一 body。Web URL 仍由 Loader 结算和 required-entry audit 控制，但这个就绪点不会物化 combo body；index 请求读取当时的最新 graph。

Theme 的 Host 贡献会前置到 index 收集顺序。head 中的 CSS 选择初始文档画布调色板，`system` 偏好直接使用 `prefers-color-scheme`；body 脚本在加载页面和应用模块之前应用既有的调色板属性与字号变量。

`immediately` 层级完成 factory 注册后，内核创建全部 Loader entry，等待 Cordis 静止，并要求每个 fiber 都进入 ACTIVE。随后调用 `ctx.uiRenderer.mount(container)`。动态 `ui-renderer` 包拥有 React、slot 渲染、已有启动 DOM 的 hydrate 和 React root 生命周期；启动内核与失败页保持 React-free。

### 依赖声明

每个 Client 包都把 Cordis 保持为范围一致的 `peerDependencies` 和 `devDependencies`；Cordis 是唯一的 peer。Browser import、类型引用、模块扩充与 `dsh.client.inject` 都是开发输入，因为 Client 构建与发布 profile 会提供其运行期身份。同时发布 Host 入口的包把该入口的运行期 value import 放在 `dependencies`。[发布依赖门面](../process/2026-08-26-published-dependency-faces.zh.md)负责包发现、例外与显式 Host 名册。

普通安装库仍放在 `dependencies`：动态构建可以内联私有实现，而 `staticLinked` 库会保留 bare import 交给最终宿主。各构建 face 独立决定 external，不由 npm 区段推导。发布文件列表覆盖产物实际可达的每个运行期入口、相对资产和声明文件。

`verify-package-dependencies` 检查并修复依赖区段。`verify-client-packages` 检查构建形态、parser preload 对齐、共享模块请求和模块图无环性。仓库 publint pass 负责检查发布闭包。

## Alternatives considered

**立即把所有 client 包改为动态插件。** `ui-primitives` 与 `ui-slots` 仍提供同步实体，且没有独立 service 或 slot 生命周期；只加 manifest 声明不会移除这些 import。`ui-slots`、`ui-primitives`、`ui-dockkit` 改为带 `immediately: true` 的动态插件包，它们的实体导出仍然保留，是会逐步缩减的历史例外（[决定](2026-11-27-client-packages-as-immediately-dynamic-plugins.zh.md)）。

**为 modules 生成单独的 `client-static.js`。** 该包仍是动态图 row 和 Cordis 插件，只有 factory 提前到达。第二份产物会把宿主策略编码进文件名，并让同一源码产生两个运行期产品。

**把全部共享模块编进 Vite entry。** 这会让业务插件失去部署组合与插件级替换能力，包括 renderer 和主题。

**保留通用模块 provider 声明。** Package row、精确静态 key 和 `immediately` row 的登记所提供的 id 已命名全部提供方；声明式别名会给每个包增加另一套归属协议，[React 运行时 row Note](2026-11-28-react-runtime-as-a-client-row.zh.md) 同样否决了它。

**在 `apps/web/index.html` 中硬编码预载 URL。** URL 与 `rev` 属于 host 当前 graph。改写实际返回的 HTML 才能让 queue、bundle URL 和 manifest 使用同一 graph revision。

## Consequences

内部 DSH 关系仅放在开发区段时，bundle 内容仍保持稳定，因为每个构建 face 都直接声明 external。静态库继续由宿主装配，动态包则保留统一产物与生命周期治理。发布 profile 拥有完整 Client 包名册，因此各 Client 包不再要求 npm 通过 peer placement 重复求解同一张图。

启动协议依赖 modules 的 package id，modules 还必须保持运行期自包含。Combo 生成保留其普通 package 产物，并为其他全部 row 提供一条共享初始传输；HMR 使用同一条路由，并只把该 row 作为资源。响应 body 的延迟生成会把拼接移到首次访问，而 map 的独立延迟生成会让仅供调试器使用的工作不进入脚本交付路径。缺少 bootstrap registration 会在 Cordis 启动前失败；后续插件 import、apply 与 service 等待失败仍由启动页的 ACTIVE 扫描呈现。

外壳消费已构建 `lib/` 产品，因此在相关 build 或 watcher 运行前，源码与浏览器产物可能漂移。仅源码 typecheck 通过不能证明实际服务的应用使用同一份代码。

`client-store` 是静态链接的 Client 库，由外壳播种；store service 将是一个独立的包，而不是对这个包的转换。`ui-slots`、`ui-primitives` 和 `ui-dockkit` 是带 `immediately: true` 的动态插件包（[决定](2026-11-27-client-packages-as-immediately-dynamic-plugins.zh.md)）。
