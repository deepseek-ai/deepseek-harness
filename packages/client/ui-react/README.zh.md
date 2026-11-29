---
description: "通过组合中的一个 row 向 Web 客户端的浏览器模块表提供 React、React DOM 和 TanStack Virtual；替换这个 row 即可更换 React 运行时。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-react

[English](README.md) | 中文

## 概述

挂载这个 row 后，Web 组合中的每个浏览器插件在 require 时都会得到同一份 React、React DOM 和 TanStack Virtual。Web 外壳不打包这些库，所以替换内置 Web 组合的自定义 `cordis.yml` 必须列出这个 row：缺少它时，每个 require 其中某个 id 的插件都以 `require("react/jsx-runtime") missed the module table` 导入失败，启动页会列出它们。要让组合运行在另一个 React 构建上，把这个 row 替换为提供相同模块 id 的包。重新构建这个 row 之后，请刷新已打开的页面。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

Web 应用 bundle 挂载这个 row；它不接受配置。

### 何时选用

每个渲染客户端的 Web 组合都需要恰好一个提供下列 id 的 row。除非组合必须运行在另一个 React 构建上，否则保留这个 row。替换包必须提供全部五个 id，并声明 `dsh.client.immediately: true`，因为模块系统只接受 `immediately` row 提供的 id。只挂载一个提供方：模块系统会拒绝第二个提供方的登记，并指出第一个提供方。

### 最小配置

```yaml
- id: ui-react
  name: '@deepseek-ai/dsh-client-ui-react'
```

这个 row 声明 `immediately: true`，所以它的脚本在启动的第一阶段运行，早于任何插件被导入。它在组合中的位置不影响结果。

### 提供的模块

| 模块 id | 内容 |
|---|---|
| `react`、`react/jsx-runtime` | React 及其 JSX 运行时 |
| `react-dom`、`react-dom/client` | React DOM 及其 root API |
| `@tanstack/react-virtual` | 列表虚拟化 hooks |

插件代码按上表的 id 导入这些模块，其 bundle 把它们留给模块表，见[共享模块表](../web/README.zh.md#the-shared-module-table)。每个 id 应答的是该模块自己的导出，所以任何打包器构建的 bundle 都按其通常的 CommonJS interop 读取它们。同一页面的所有插件得到相同的实例，版本为本包 `package.json` 声明的版本；模块表不按插件协商版本。

产品代码从不导入 `@deepseek-ai/dsh-client-ui-react` 或它的 `/client` 入口，该入口只导出一个空的 `apply`。需要测试进程自己那份 React 的进程内测试页面，会在本 row 的位置挂载客户端测试运行时的提供者 row（[`react-test-provider.ts`](../../test-support/client-runtime/src/assembly/react-test-provider.ts)）。

### 插件包的依赖声明

导入这些模块的插件包，在自己的 `devDependencies` 中声明对应的官方 npm 包（`react`、`react-dom` 或 `@tanstack/react-virtual`），并按包名导入；它不声明 `@deepseek-ai/dsh-client-ui-react`。这类依赖只用于开发：它服务于类型检查和单元测试，而插件包的 bundle 把导入留给模块表，所以在页面里插件拿到的是本 row 提供的实例。安装的那一份不会在页面里运行，因此它的版本范围应与本包 `package.json` 中的版本兼容。Client 包的 manifest 要求（包括 React 类型包在哪里声明）见[依赖规则](../AGENTS.md#dependency-declaration)。

### 只有这个 row 所在的层可以提供模块 id

[提供模块 id](../modules/README.zh.md#provided-module-ids) 是 Client 模块系统的一个受限机制，目前只有本包使用。消费者同步 require 被提供的 id，且不指明提供方，所以只有 `immediately` 层的包可以提供，因为它的脚本先于任何其他 bundle 的导入执行。Client 构建预设拒绝其他包使用 `provides` 选项，模块系统也拒绝其他 row 的登记。这一机制不是给功能插件用的别名或替换能力：被提供的 id 不能接管已经登记的模块。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——点击展开</summary>

[`tsdown.config.ts`](tsdown.config.ts) 把每个 id 映射到重新导出该模块的源文件，因此这层依赖就是一个普通 import，TypeScript 和依赖检查工具都能看到。共享 Client 预设把每个文件构建成以文件命名的独立分片，`lib/client.js` 只保留包入口：

```js
window.__ModuleLoader__.load({ id: '@deepseek-ai/dsh-client-ui-react', chunk: 'client.react.js', deps: ['./client.rolldown-runtime.js'], factory })
window.__ModuleLoader__.load({ id: '@deepseek-ai/dsh-client-ui-react', chunk: 'client.react-dom.js', deps: ['./client.rolldown-runtime.js', './client.react.js'], factory })
// client.react-jsx-runtime.js, client.react-dom-client.js, client.react-virtual.js
window.__ModuleLoader__.load({
  id: '@deepseek-ai/dsh-client-ui-react', deps, factory,
  provides: { 'react': require => require('./client.react.js'), /* … */ },
})
```

入口登记把这五个分片文件列为 `deps`，`immediately` 层因此在 boot 内核创建任何 Loader 条目之前就把它们下载并登记好，消费者 require 任何 id 时它都已有应答。模块在第一次请求其 id 时才物化。在本包内，每个 id 只被打包进重新导出它的那个文件的分片；`react-dom`、`react-dom/client` 和 TanStack Virtual 的分片改为 require React 的分片，不再各自携带一份，因此页面上只有一个 React。

| 文件 | 作用 |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | 浏览器入口：空的 `apply` |
| [`src/client/react.ts`](src/client/react.ts) 及其四个同级文件 | 每个被提供的模块一个文件：import 该模块并作为默认导出 |
| [`src/index.ts`](src/index.ts) | 空的 Host Loader 入口 |
| [`tsdown.config.ts`](tsdown.config.ts) | 把每个被提供的模块 id 映射到它的源文件 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [Web 启动内核](../web/README.zh.md#the-shared-module-table) — 共享模块表，以及外壳自己预置的模块。
- [Client 模块系统](../modules/README.zh.md#provided-module-ids) — 提供的模块 id、惰性物化和 `immediately` 层。
- [Client 编写规则](../AGENTS.md#shared-modules-and-the-module-graph) — 插件 bundle 如何请求共享模块。
- [决策记录](../../../.agents/notes/implemented/architecture/2026-11-28-react-runtime-as-a-client-row.zh.md) — 外壳为什么不含 React，以及声明为什么是登记上的字段。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包向 Client 插件提供浏览器库，不注册任何面向模型的内容。

#### KV Cache 影响

无；本包既不组装也不发送模型请求。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

这些限制是本包当前的约束，不是任务清单。

- **重新构建这个 row 后需要刷新页面** — 已打开的页面会加载重新构建的 bundle 并重新提供这些 id，不报告错误，但每个已经 require 过 React 的 bundle 保留它拿到的实例。此后加载或替换的插件拿到重新构建的 React，而页面的渲染器并不驱动它：该插件的 slot entry 以 `Cannot read properties of null (reading 'useState')` 失败。重新构建本包后请刷新页面；重载驱动不会代为刷新。
- **React 未压缩** — React 发布的 production 文件未经压缩，而共享 Client 预设不缩短局部名称，所以 `lib/client.js` 比压缩过的 React 构建大。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
