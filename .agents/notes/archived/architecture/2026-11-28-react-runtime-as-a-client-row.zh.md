# Agent Note: the React runtime as a replaceable Client row

Status: implemented
Archived: 2026-12-13

[English](2026-11-28-react-runtime-as-a-client-row.md) | 中文

> [Client 外壳分层 Agent Note](2026-08-15-client-shells-and-dynamic-packages.zh.md) 负责所有 Client 包的构建形态、共享模块请求和依赖声明。本 Agent Note 取代那篇中的两项决定：Web 外壳预置 React 和基于 React 的第三方库；模块请求只有两种提供方。`client-store` 仍是由外壳预置的 `staticLinked` 库（[三个 Client 包的 Agent Note](2026-11-27-client-packages-as-immediately-dynamic-plugins.zh.md)）。

## Problem

Web 外壳打包 React、React DOM 和 TanStack Virtual，并预置它们的模块表 id。因此一个部署的 React 运行时在外壳构建时就已确定：组合不重新构建 `apps/web` 就无法运行在另一个 React 构建（例如另一个大版本）上，而客户端的其他部分都是组合可以替换的 row。启动内核用纯 DOM 渲染启动页，不调用 React，它的 bundle 却携带了全部 React。

外壳之外的提供方必须满足两个约束。插件 bundle 的 factory 在被导入时同步调用 `require('react')`，而启动内核并发创建所有 Loader entry，所以这些模块 id 必须在任何 entry 被导入之前就能得到应答。页面还必须只有一份 React：`react-dom`、`react-dom/client` 和 TanStack Virtual 必须运行在插件以 `react` 拿到的那个实例上。

## Decision

### `ui-react` 提供五个模块 id

[`@deepseek-ai/dsh-client-ui-react`](../../../../packages/client/ui-react/README.zh.md) 是带 `platform: 'web'` 和 `immediately: true` 的动态插件包，Host `apply` 为空，`/client` 入口只导出一个空的 `apply`。它的 row 向模块表提供 `react`、`react/jsx-runtime`、`react-dom`、`react-dom/client` 和 `@tanstack/react-virtual`，[`packages/bundle/web-app/cordis.patch.yml`](../../../../packages/bundle/web-app/cordis.patch.yml) 列出了这一 row。组合把这一 row 替换为提供相同 id 的包，即可更换 React 运行时。

[`PLATFORM_MODULES`](../../../../packages/client/web/src/platform.ts) 不变：它仍是每个动态 bundle 留给模块表的说明符列表，变化的只是这五项的提供方。

### 外壳预置 Cordis、Zod 和 `client-store`，并拒绝 React

[`seed.ts`](../../../../packages/client/web/src/seed.ts) 登记内核自身运行所依赖的 `@deepseek-ai/cordis`、`zod`，以及 `staticLinked` 的 `client-store`。`client-store` 只 import Zustand 的 vanilla 与 middleware 入口和 Immer，所以外壳不含 React。页面或 Worker bundle 的模块图直接或经由依赖 import `react` 或 `react-dom` 时，[`rejectShellReact`](../../../../apps/web/reject-react.ts) 让 `apps/web` 的构建失败，并指出是哪个模块引入的。

### 声明写在 bundle 入口登记的 `provides` 字段上

bundle 传给 `window.__ModuleLoader__.load()` 的对象可以带 `provides`：一组模块 id，每个 id 对应一个与 `factory` 同签名的函数（[`DshClientModuleManifest`](../../../../packages/util/package-manifest/src/client-module.ts)）。模块系统把每个 id 记为由登记的包提供。`require` 或 `import` 找不到某个 id 的 record 和 factory 时，模块系统用提供方包的 `require` 调用该 id 的函数一次，并把结果缓存为归该包所有的 record。被提供的 id 按完整文本精确匹配：`react-dom/client` 不会被当作名为 `react-dom` 的包的入口，`<被提供的 id>/client` 也不会被改写成该 id。提供方包被失效、替换或逐出时，它提供的 id 及其 record 一并丢弃，其脚本下次执行时重新提供；只要还有保留下来的 entry 请求过它提供的模块，清理就会保留提供方包。

声明写在登记上，是因为模块系统本来就从登记获知 bundle 的模块 id、分片和元数据。这条声明随使它成立的脚本到达，在该脚本执行时生效，并随作出声明的包离开。manifest 字段、Host service 和 boot graph 字段都不持有可能与 bundle 不一致的第二份副本，也不需要排序规则：启动内核在创建任何 Loader entry 之前就执行 `immediately` 层的脚本。

### 只有 `immediately` row 可以提供模块 id

消费者同步 require 被提供的 id，且不指明提供方：`react` 是基座请求，不是 `dsh.client.external` 边，图中没有任何东西把提供方排在消费者之前。只有第一阶段这一层的脚本一定在任何 bundle 被导入之前执行。因此这条限制由两层强制。构建预设拒绝未声明 `dsh.client.immediately: true` 的包使用 `provides` 选项。模块系统在脚本登记时拒绝以下情形的 `provides` 字段：分片登记、其包不是 boot graph row 的登记，以及非 `immediately` row 的登记；它还拒绝已经是已登记模块、boot graph row 或另一个包所提供 id 的 id。被拒绝的登记不留下任何登记。

`provides` 是 `client-modules` 的一个受限机制，目前只有 `ui-react` 使用。它不是给功能插件用的别名或替换能力：被提供的 id 不能接管已有模块，功能插件仍通过 Cordis service 共享行为、通过 slot 共享 UI。

### 每个被提供的模块是一个包内分片

共享的 Client 预设接受 `clientBundle(dir, libEntry, { provides: { '<id>': 'src/client/<file>.ts' } })`（[`tsdown.client.ts`](../../../../packages/client/tsdown.client.ts)）。列出的每个文件 import 自己的模块并把它作为默认导出，因此这层依赖就是一个普通 import，TypeScript 和依赖检查工具都能看到；预设把该文件作为浏览器构建的又一个入口，构建成以文件命名的分片。`client.js` 只保留包入口：它的登记在 `deps` 中列出这些分片文件，并把每个被提供的 id 写成一个 require 其分片的函数。

```js
load({ id: '<package>', chunk: 'client.react.js', deps: ['./client.rolldown-runtime.js'], factory })
load({ id: '<package>', chunk: 'client.react-dom.js', deps: ['./client.rolldown-runtime.js', './client.react.js'], factory })
// client.react-jsx-runtime.js, client.react-dom-client.js, client.react-virtual.js
load({ id: '<package>', deps, factory, provides: { 'react': require => require('./client.react.js'), /* … */ } })
```

在提供方包内，一个 id 只被打包进重新导出它的那个文件的分片：预设把该 id 的其他所有导入都解析到这个分片文件，打包器因此不会把实现拆成共享分片，`react-dom`、`react-dom/client` 和 TanStack Virtual require 的是同一个 `client.react.js`。被提供的 id 以它的文件导出的名字空间作答：ES 模块就是模块本身，CommonJS 包则是打包器的 interop 名字空间。每个模块在首次被请求时才物化，现有的分片协议已经覆盖分片命名、归属和移除。

## Alternatives considered

**`package.json` 中的 `dsh.client.provide` 字段。** Host 会就 bundle 的内容另发一份声明，它可能与 bundle 不一致；[外壳分层 Agent Note](2026-08-15-client-shells-and-dynamic-packages.zh.md) 出于同一理由否决了声明式别名。

**Host `clientModules` service 的 API。** 浏览器 bundle 携带哪些模块是该 bundle 的属性，不是 Host 组合的属性，而且 boot graph 需要新增字段才能传递它。

**在 `create()` 之前调用的 install 接口。** 它会增加第二种把模块放进模块表的方式，并在启动之前引入脚本之间的顺序。

**由包内构建脚本追加别名登记。** 在包自己的登记之后写 `load({ id: 'react', factory })` 不需要改模块系统，但别名不归任何包所有：替换该 row 后别名仍然登记着，重建的脚本因重复登记而失败，而且每个提供方都要自己写构建步骤。

**从 `/client` 导出命名空间。** 登记要从入口的导出里读取 `React`、`ReactDom` 等；这样入口物化时所有模块都会求值，消费者拿到的是命名空间副本而不是模块自己的导出，入口还多出不允许任何 bundle import 的实体导出。

**先于其他 row 创建提供方 row。** 启动内核中的排序规则或为此设置的 row 标记，只是重复 `immediately` 层已经保证的事实。

**由同一个 row 提供 `client-store`。** store 不 import React，外壳已预置它；挪过去会让每个组合为一个不含 React 的库依赖 React row，并让 Zustand 和 Immer 经由第二个 bundle 分发。

**把 React 留在外壳并去重。** 外壳仍会固定每个组合的 React 构建。

## Consequences

- Web 组合必须列出一个提供这五个 id 的 row。没有这样的 row 时，每个 require 这些 id 的 bundle 都导入失败，启动页会列出它们。有两个时，模块系统拒绝第二个登记，并指出第一个提供方。
- 外壳的 `index-*.js` 减少约 251 kB，gzip 后约 78 kB。`ui-react` 的 `client.js` 约 518 kB，gzip 后约 106 kB，因为 React 发布的生产文件未经压缩，预设也不缩短局部名称，所以首次加载的 gzip 传输量多约 28 kB。
- 在已打开的页面中替换 `ui-react` 会留下两个 React 实例。页面加载重建后的脚本，该脚本重新提供这些 id，但已经 require 过 React 的 bundle 保留它拿到的实例，此后物化的 bundle 拿到重建后的实例。后者的组件调用的 hook 不受页面渲染器驱动，其 slot entry 以 `Cannot read properties of null (reading 'useState')` 失败，直到页面重新加载。HMR 驱动不会为这一 row 重新加载页面。
- 需要测试进程自己那份 React 的进程内测试页面，会在本 row 的位置挂载客户端测试运行时的提供者 row（[`react-test-provider.ts`](../../../../packages/test-support/client-runtime/src/assembly/react-test-provider.ts)）；它的 `provides` 取代本 row 的这些 id 而不是与它们竞争，因此应用与 `@testing-library/react` 共用一个 React 实例。产品组合保留本 row。
- 没有门禁检查组合是否有提供方；缺少提供方的组合在启动时因 id 缺失而失败。
- 测试固定了模块系统（[`loader.client.spec.ts`](../../../../packages/client/modules/tests/loader.client.spec.ts)、[`entries.client.spec.ts`](../../../../packages/client/modules/tests/entries.client.spec.ts)）、预设选项及由同一预设构建的消费者（[`client-bundle-chunk-deps.client.spec.ts`](../../../../scripts/client-bundle-chunk-deps.client.spec.ts)）、构建出的 row（[`client-bundle.client.spec.ts`](../../../../packages/client/ui-react/tests/client-bundle.client.spec.ts)）、外壳预置（[`seed.client.spec.ts`](../../../../packages/client/web/tests/seed.client.spec.ts)）和外壳的 React 规则（[`reject-react.spec.ts`](../../../../apps/web/tests/reject-react.spec.ts)）。
