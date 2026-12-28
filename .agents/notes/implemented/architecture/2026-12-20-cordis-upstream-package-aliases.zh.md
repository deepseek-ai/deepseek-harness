# Agent Note: 插件以上游名称依赖 vendored Cordis 包

Status: implemented

[English](2026-12-20-cordis-upstream-package-aliases.md) | 中文

## 问题

DSH 以 `@deepseek-ai` scope 发布 vendored Cordis 副本（[rescope](../../../../docs/rescope.zh.md)），每个插件都用这些名称导入：`import { Context } from '@deepseek-ai/cordis'`、`declare module '@deepseek-ai/cordis'`，以及 `cordis.yml` 中的 `name: '@deepseek-ai/cordis-plugin-timer'`。这些名称会扩散到每个第三方插件的 `package.json`、源码和发布的声明中。日后 vendored 副本向上游 Cordis 收敛时，这些插件都必须再次重命名依赖、导入和模块扩充，这在 1.0 之后对每个插件作者都是破坏性变更。vendored 副本目前仍与上游存在分叉，因此 DSH 还不能依赖上游包。

## 决策

插件和 DSH 自身以上游名称指代 vendored Cordis 包，并通过 `npm:` 别名安装发布包，例如 `"cordis": "npm:@deepseek-ai/cordis@^4.2.1"` 和 `"@cordisjs/timer": "npm:@deepseek-ai/cordis-plugin-timer@^1.3.1"`。源码导入 `cordis`，并扩充 `declare module 'cordis'`。日后向上游收敛时只改变依赖的值。

- **一张表。** [`dsh-official-bundles`](../../../../packages/util/official-bundles/README.zh.md#cordis-package-aliases) 中的 `CORDIS_PACKAGE_ALIASES` 把每个上游名称与其发布名称配对：`cordis`、`cosmokit`、`schemastery`，`@cordisjs/{include,group,timer,hmr,http,logger-console}` 对应 `@deepseek-ai/cordis-plugin-<同名>`，`@cordisjs/element` 和 `@cordisjs/fetch-file` 对应 `@deepseek-ai/cordis-element` 和 `@deepseek-ai/cordis-fetch-file`。该包已经保存由安装持有的包列表，没有运行时身份，并且是 app-boot 和插件管理器的依赖。
- **两个名称是同一个包。** [App-boot 的 profile 解析](../../../../packages/boot/app-boot/README.zh.md)在只声明了其中一个名称时，用另一名称的运行时条目响应对任一名称的请求，覆盖 ESM 和 CommonJS，适用于 profile、已安装的包、把任一名称声明为 peer 的 linked root、profile 本地包和 bundle 插件绑定；随后 Node 查找声明的名称，因此两个名称加载同一个文件和同一个模块实例。[Web shell](../../../../packages/client/web/README.zh.md) 用同一个命名空间对象在两个模块 id 下预置 Cordis。兼容性准入、插件管理器保护、bundle 插件绑定和 Typert 分析器都通过这张表比较名称。仍然导入 `@deepseek-ai/cordis` 的旧插件，在声明 `cordis` 的安装上运行时照常工作。
- **发布名称和版本不变。** 这些包保留 `@deepseek-ai` 名称和 DSH 发布版本，只有依赖的键改变。版本号领先于上游（例如 `@deepseek-ai/cordis` 4.2.1 对比上游 4.0.0-rc.15），因此依赖必须始终使用 `npm:` 形式：普通的 `"cordis": "^4.2.1"` 指向的是注册表上的上游包。
- **Loader 和 IM 包没有别名。** 上游在 4.0.0-rc.14 之后移除了 `@cordisjs/loader`，改用 `spec`、`group` 和 `include`，别名会把插件绑定到一个已停用的名称；Loader 保持 `@deepseek-ai/cordis-plugin-loader`，直到 DSH 不再使用它。IM 包派生自 Satori，是 DSH 自有的分叉。

## pnpm 与别名 peer

写作 `"cordis": "npm:@deepseek-ai/cordis@^4.2.1"` 的 peer 依赖在 pnpm 11.28.5 下安装时没有警告，开启严格 peer 依赖也能通过；pnpm 10.33 会误报 `unmet peer`，只有严格安装会因此失败。写作普通范围的 peer 安装时没有警告，但会让 npm 自动安装上游包，因此插件使用别名形式。`pnpm pack` 在 `dependencies` 和 `devDependencies` 中把 `workspace:@deepseek-ai/cordis@~` 改写为 `npm:@deepseek-ai/cordis@~<version>`，但在 pnpm 11.28.5 下会把 `peerDependencies` 中的改写为 `npm:@deepseek-ai/cordis@*`；仓库的发布流程必须恢复 peer 范围或显式写出它。

## 考虑过的替代方案

**在分叉消除之前保留 `@deepseek-ai` 名称。** 在那之前编写的每个插件都会带着 scoped 名称，最终的切换会一次性破坏所有插件，而不是现在、在 1.0 之前完成。

**以上游名称发布。** harness 会发布名为 `cordis` 和 `@cordisjs/*` 但并不拥有的包，这正是 [rescope](../../../../docs/rescope.zh.md) 要避免的。

**把发布包重命名为更短的名称，例如 `@deepseek-ai/include`。** 别名已经让导入名称与发布名称解耦，重命名会给已安装的 profile 再增加一次迁移，而且 scope 内的短通用名称会与无关的包冲突。

**让发布版本与上游对齐。** 同一名称下的发布版本不能回退，相同的版本号也会暗示内容相同，而源码仍有差异。

**用 Loader builtin 映射名称。** builtin 只响应 `cordis:` 行；插件内部的导入、CommonJS 请求和 Web 模块表仍然找不到另一名称。

## 影响

插件作者只需一次性修改 `package.json` 的键、导入和模块扩充；不做修改的插件仍能加载，只有当其使用方只安装上游名称时，它的类型声明才不再合并。profile 解析器和 Web 模块表为未命中的名称多做一次查找。实验性 webworker packer 为浏览器构建的 Worker 镜像只解析声明的名称。日后向上游收敛时，只需替换别名的值和表中条目，无需改动插件源码。
