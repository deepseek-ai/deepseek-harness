# 开发指南

[English](development.md) | 中文

搭建教程引导新贡献者从准备前置条件开始，直到检出目录通过检查。后面的贡献者参考介绍仓库布局、日常工作流和 CI 组织方式。设计依据与实现细节属于链接的 Agent Note 和脚本。

<a id="setup-tutorial"></a>

## 搭建教程

### 前置条件

- Node.js 要求 24.22.3 或更高的 24.x 版本，或 26.13.1 或更高版本。CI 覆盖 24.22.3、最新的 24 和 26。
- 启用 Node.js TypeScript 类型剥离。仓库构建脚本用 tsdown 的 native 配置加载器加载 `tsdown.config.ts`，并把[编译器入口](#typescript-project-layout)作为 TypeScript 文件启动，因此当 `NODE_OPTIONS` 含 `--no-experimental-strip-types` 或 Node.js 构建缺少 TypeScript 支持时会失败；`pnpm run build` 会先检查这一条件并指出原因。
- 启用了 Corepack 的 pnpm。仓库在 `package.json` 中固定使用 `pnpm@11.28.5`；如果 `pnpm --version` 无法通过 Corepack 解析，请先运行 `corepack enable`。
- Git 2.26 或更高版本；钩子设置会启用 Git 的 worktree 专属配置扩展。
- 构建自动电脑操作辅助程序时，macOS 需要安装包含 Swift 6 和 Python 3 的 Apple Command Line Tools，Windows 需要安装 .NET 10 SDK。不需要自动电脑操作时，参见[辅助程序选择](#cua-helper-build)。
- 可选：一个 DeepSeek API key，用于 Web、headless 和 ACP（Agent Client Protocol）自动化 agent（智能体）演示以及真实 API 的 e2e 测试。

### Windows 与 WSL 2

在 Windows 上，可以使用原生工具开发，也可以通过 WSL 2 使用 Linux 环境。WSL 2 既可用于验证 Linux 行为，也可在原生依赖编译或文件系统权限阻碍 Windows 开发时提供使用 Linux 工具链的途径。每种环境都需要准备相应的运行时、编译工具和权限；WSL 是可选项。

将检出目录、已安装的依赖和工具链放在同一操作系统环境中。使用 WSL 2 时，将检出目录放在 Linux 文件系统中；使用 Windows 原生工具时，则使用 Windows 文件系统。跨两种文件系统访问会给 Git、依赖安装和构建等 I/O 密集型操作增加开销。参见微软的[文件存储与性能指南](https://learn.microsoft.com/en-us/windows/wsl/filesystems#file-storage-and-performance-across-file-systems)。

在每种环境中分别安装依赖，因为不同操作系统使用的原生二进制和链接可能不同。测试结果适用于执行测试的环境；Windows 特有行为仍需在原生 Windows 上验证。

### 首次搭建

pnpm 使用严格的符号链接布局，让未声明的依赖直接失败，而不是依赖提升。依赖的构建脚本必须明确列入 `pnpm-workspace.yaml` 的允许列表。

在仓库根目录安装依赖：

```sh
pnpm install
```

安装过程还会通过 [`scripts/install-lefthook.mjs`](../scripts/install-lefthook.mjs) 配置 worktree 本地的 Lefthook 钩子，并由该脚本执行钩子路径的安全检查。

[DevTools 前端](../packages/experimental/inspector/README.zh.md#use-this-package)通过固定版本的 npm 源码包和 Vite 在本地编译。依赖安装完成后，构建不需要网络连接或安装浏览器。workspace 与发布包的安装过程都不运行 DevTools 资源下载 hook；发布的 Inspector 包包含已构建的前端。

如果依赖是从缓存恢复或 `postinstall` 被跳过而导致钩子缺失，请手动安装：

```sh
node scripts/install-lefthook.mjs
```

如果包装脚本拒绝现有 Git 配置或报告陈旧锁，请遵循其诊断，不要凭猜测编辑 worktree 元数据。移动检出目录后，请重新运行包装脚本以重新生成自有路径。

新克隆后请先运行一次类型检查：

```sh
pnpm run typecheck
```

`pnpm run typecheck` 成功退出即表示搭建完成。

## 贡献者参考

<a id="typescript-project-layout"></a>

### TypeScript 项目布局

仓库使用相互隔离的 Host 与 Client aggregate。普通包只登记进其中一个 aggregate——Host 包进入 [`tsconfig.host.json`](../tsconfig.host.json)，Client 包进入 [`tsconfig.client.json`](../tsconfig.client.json)——需要两侧直接对同一份源码做类型检查的共享 leaf 包由两个 aggregate 同时引用。具有不同 Host 与 Client compiler face 的包拆分为各自的 leaf 配置并由对应 aggregate 引用（由 [`scripts/check-workspace-constraints.ts`](../scripts/check-workspace-constraints.ts) 强制检查）。

| 文件 | 角色 | 是否构成 program？ |
|---|---|---|
| `tsconfig.json` | solution 根：`extends` base、`files: []`、引用两个 aggregate。它是 tsserver 发现入口，也是显式执行整张 Project Reference 图时的入口；经继承的 `paths` 充当 tsx 运行 `scripts/` 时的解析配置。 | 否 |
| `tsconfig.host.json` | Host aggregate：Host 包、示例、测试、脚本、website，以及拆分包的 Host leaf。 | 是 |
| `tsconfig.client.json` | Client aggregate：`packages/client/*` 包及其测试、`apps/web`，以及拆分包的 Client leaf。 | 是 |
| `tsconfig.base.json` | 共享 compilerOptions 与源码 `paths` 映射。同时是各 vitest 配置让 vite-tsconfig-paths 指向的解析门面：它没有 `include`，因此其 `paths` 适用于任何 importer。 | 否 |
| `tsconfig.base.client.json` | 浏览器编译设置（`jsx`、DOM lib、`types: []`），由 Client aggregate 和每个 `packages/client/*` 包 extends。 | 否 |

这些 program 可以用三种可互换的 TypeScript 编译器编译和做类型检查：`typescript6` 是 `typescript` 依赖里的 JavaScript 编译器；`typescript7` 是官方的原生编译器，冷跑 `typecheck` 或 `build` 时比 `typescript6` 快四到五倍；`tsrs` 即 [tsrs](https://github.com/oxc-project/tsrs)，是 TypeScript 7 的 Rust 移植，速度更快，内存约为 `typescript6` 的一半。会编译的命令按下面三条规则判断，最先满足的那条决定所用的编译器：

1. `DSH_TYPESCRIPT_COMPILER` 指定编译器，在任何机器上都有效。取值不是这三个名字时，命令在任何步骤开始之前就报错。
2. `DSH_LEGACY_TYPESCRIPT_COMPILER=1` 是 legacy 开关：任何机器都用 `typescript6`。未设置或为空表示关闭；其他取值同样在任何步骤开始之前报错，第一个变量已经指定编译器时也不例外。
3. 两个变量都没有设置时，CI 机器（`CI=true`）用 `typescript7` 编译，其他机器用 `tsrs`。

这项选择对每条会编译的命令生效，包括 `typecheck`、`build`、`dev:web`、pre-push 钩子和包脚本。有两个门禁始终用 `typescript6` 编译：`verify-node-next-types` 和 `pnpm run check:windows-wine`。门禁、Typert、测试和编辑器导入的编译器 API 不受影响，它始终来自 `typescript` 依赖，即 TypeScript 6。在 CI 中，仓库变量 `DSH_LEGACY_TYPESCRIPT_COMPILER` 就是 legacy 开关，所有工作流一起切换。决定、机制和测量数据见[编译器 Agent Note](../.agents/notes/implemented/process/2026-11-28-typescript-7-native-compiler.zh.md)。

启动编译器只能经过编译器入口 [`scripts/typescript-compiler.ts`](../scripts/typescript-compiler.ts)。命令文本写 `tsc-compat`，参数与 `tsc` 相同：包脚本里写 `tsc-compat -b tsconfig.client.json`，终端、工作流、钩子和 shell 脚本里写 `pnpm exec tsc-compat -b tsconfig.client.json`；仓库脚本则导入这个模块。`pnpm run hygiene` 的 `verify-typescript-compiler` 检查项会拒绝其他启动方式，因为裸的 `tsc` 用哪个 TypeScript 大版本编译，取决于执行它的是哪个包的脚本。

`pnpm run typecheck:cross-check` 用另一个 TypeScript 大版本的官方编译器再做一次类型检查：用 `typescript6` 构建时是 `typescript7`，用 `typescript7` 或 `tsrs` 构建时是 `typescript6`。PR（Pull Request）把它作为必需的 job `node 24 / typecheck (other TypeScript major)` 运行，所以只有那个大版本才报的错误也会让 PR 失败。

`pnpm run verify-compiler-parity <compiler> <compiler>` 逐项比较三者中的任意两个：步骤结果、诊断、产物文件名和产物文件字节。其中一个是 `typescript6` 时要加 `--outputs names`，因为它写出的文本按设计就与另外两个不同。这条命令会删除构建产物，要单独运行。`typescript7` 与 `tsrs` 的版本要在同一个改动里一起升级，升级后运行 `verify-compiler-parity typescript7 tsrs`。

`typescript6` 的每一次编译都带 8 GiB 的 Node 老生代堆上限；这是单个编译进程的上限，并发的构建步骤还需要更多内存。冷跑 `typecheck` 或 `build` 时，进程树的内存峰值用 `typescript6` 约为 8 到 12 GiB，用 `typescript7` 约为 13 GiB，用 `tsrs` 为 4.5 到 7 GiB。`DSH_GATE_CONCURRENCY=1` 让步骤逐个运行，可以把 `typescript7` 跑 `typecheck` 的峰值降到约 9 GiB；`pnpm run build:official --serial` 即使设置了 `DSH_GATE_CONCURRENCY` 也不让构建步骤重叠，DSH 发布工作流使用这个选项。

Host 与 Client 保持两个 aggregate program，是因为两侧在相同键下以不同服务对 cordis `Context` 接口做声明合并；单一 program 同时看到两份合并会报冲突。这种冲突只存在于 `ts.Program` 内部——模块解析永远不会触发它——所以 solution 可以同时引用两个 aggregate，一个 paths 门面也可以横跨两侧。由此推出三条纪律：

- `tsconfig.base.json` 永不添加 `include` 或 `files`：它们会泄漏进每个 extends 它的包项目，并收窄门面的全匹配范围。
- 构造全仓 `ts.Program` 的脚本显式以 `tsconfig.host.json` 或 `tsconfig.client.json` 为种子——根 solution 永不作为种子，因为把两个 aggregate 展平进一个 program 会撞上 `Context` 合并冲突。
- 新包只登记进一个 aggregate；只有拆分包同时携带两个 leaf 配置，共享 leaf 在两侧需要对同一份源码做类型检查时登记进两个 aggregate。包同时具有 Node loader 入口和 browser 入口并不构成拆分理由；普通 Client 插件的两份运行时产物都在 Client 构建阶段生成。

Host 与 Client 源码需要不同 compiler face 的包（例如 [`api/remotes`](../packages/api/remotes/README.zh.md) 的 Host Typert 生成与 Client 生成 `/remote` 声明、[`session-query/session-log-export`](../packages/session-query/session-log-export/README.zh.md) 的 Node 归档生成与浏览器 controller，以及 `experimental/liveshare-protocol` 的 Node 线路编解码与浏览器查看页载体）拆分为 `tsconfig.host.json` 与 `tsconfig.client.json` 两个 leaf。每个拆分包的根 `tsconfig.json` 因此只作为 solution，[`tsconfig.host.json`](../tsconfig.host.json)、[`tsconfig.client.json`](../tsconfig.client.json) 与直接消费方分别引用匹配的 leaf。workspace `constraints` 门禁（[`scripts/check-workspace-constraints.ts`](../scripts/check-workspace-constraints.ts)）遍历可达的 Project Reference 图并按各引用 project 的 compiler face 检查：只有单一配置的目标可由任一 face 引用，拆分配置的目标则必须引用匹配的 leaf，不得引用 solution 根或另一侧 leaf；该门禁根据两个 leaf 配置同时存在自动发现拆分包，因此新拆分的包会自动纳入管辖。

`pnpm run build:artifacts` 产出全部产物，只检查并编译各 compiler face 的包 reference。Client 编译等待 Host 和 Desktop 的 bundle 完成：拆分 compiler face 会重写这些 bundle 步骤读取的共享 `lib/types` 文件。Client bundle 在 Client 编译后执行。产物步骤顺序为：

```sh
pnpm run build:native-system
pnpm exec tsx scripts/generate-typert.ts
tsc -b <tsconfig.host.json references>
tsdown --env.DSH_BUILD_FACE host
pnpm --filter @deepseek-ai/dsh-desktop run bundle
tsc -b <tsconfig.client.json references>
tsdown --env.DSH_BUILD_FACE client
pnpm run build:web
```

<a id="cua-helper-build"></a>

**自动电脑操作辅助程序。** `pnpm run build:artifacts` 和 `pnpm run build` 还会为当前 macOS 或 Windows 主机的架构（arm64 或 x64）构建辅助程序。Linux 没有对应的构建目标。修改原生源码后，运行 `pnpm run build:native-cua` 可单独重建辅助程序，然后重启 DSH。启动 DSH 和激活插件时都不编译或签名。

在 macOS 上，`--profile official` 或 `DSH_BUILD_CLIENT_PROFILE=official` 选择正式版 Bundle ID，需要 [Developer ID 签名](../packages/computer-use/cua-macos/README.zh.md#use-this-package)。其他构建使用开发版标识。[Windows 辅助程序](../packages/computer-use/cua-windows/README.zh.md#setup)自带运行时。本地构建在提供方包内写入 `native/.build/prepared/<arch>/selection.json`，与发布任务提供的 `native/bin` 产物分开存放。

构建时不需要本地辅助程序（例如 CI 只检查客户端产物），可设置 `DSH_SKIP_CUA_HELPER_BUILD=1`。即使已有旧产物，构建也会记录本次跳过的选择。Host 能正常启动，但除非用 `helperPath` 指定绝对路径，否则提供方不注册自动电脑操作工具。取消设置并重新构建即可恢复本地辅助程序。选择记录缺失或无效会导致激活失败，不视为主动跳过。

自动电脑操作的 animator 独立构建。在 macOS 和 Windows 上，机器装有 Swift 工具链或 .NET SDK 时，`pnpm --dir packages/computer-use/cua-animations run build:native` 与上述步骤并行运行。编译错误会导致构建失败。缺少工具链时，构建会警告并跳过 animator，但不会因此跳过辅助程序。

`pnpm run build:check` 只并发运行 `tsc -p tsconfig.host.json` 与 `tsc -p tsconfig.client.json`。project mode 依据磁盘上已有的包声明检查各 aggregate 的仓库级测试和脚本 program，从不编译 reference，因此 `build:check` 既不检测也不重建缺失或过期的 `build:artifacts` 产物；产物缺失时表现为编译器错误。`pnpm run build` 把两组步骤作为一张[调度](../scripts/run-gates.ts)依赖图运行：每个 aggregate 检查在本 face 的包编译完成后立即开始，与其余产物步骤重叠执行。三个命令中，`DSH_GATE_CONCURRENCY` 限制并发步骤数（`1` 按依赖顺序执行），`DSH_GATE_FAIL_FAST=1` 在第一个失败时停止其余步骤；否则失败只跳过其依赖方，因此会报告所有相互独立的错误。失败步骤打印自身输出，任一失败都以非零状态退出且不写 client build record。

按改动需要选择命令：

| 场景 | 命令 |
|---|---|
| 迭代包源码并需要可运行的产物 | `pnpm run build:artifacts`；`dev:web` 与 `dev:desktop` 启动前会先执行它 |
| 检查测试、脚本、benchmarks 或 website 代码的类型 | 在最近一次 `build:artifacts` 之后运行 `pnpm run build:check`；包源码有改动时先重新运行 `build:artifacts` |
| 声明 TypeScript 工作完成之前 | 在最近一次 `build:artifacts` 之后运行 `pnpm run build:check`，或运行 `pnpm run build` |
| 完整验证（与 CI 必需的构建 lane 相同） | `pnpm run build` |
| 只做类型检查、不需要 Web 与 Desktop 产物 | `pnpm run typecheck` |
| lint 或文档代码块检查 | `pnpm run lint` 或 `pnpm run doc-typecheck`；它们各自先准备 `host-contracts` |

PR 产物 builder 运行 `build:artifacts`；必需的 Linux 与 Windows 普通构建以及公开 `typecheck` 还检查仓库级测试和脚本 program。CI benchmark 准备阶段还对其临时 library 输出使用 `--noCheck`，由这些必需构建负责诊断；其他产物 builder 保留包检查。

两次 tsdown 都匹配 `vendor/*`、`vendor/im/*`、`packages/*/*` 与 `apps/cli`，Host 阶段另外匹配 `apps/desktop-host`；两者都不扫描构建产物来发现 Client 包，也不维护 Host/Client 包过滤表。包内 tsdown 配置根据 `DSH_BUILD_FACE` 决定当前阶段的入口：普通 Client 插件在 Client 阶段同时生成 Node loader 与 browser bundle；拆分的 Host/Client 包向 `clientBundle(...)` 传入 `hostPhase: true`，在 Host 阶段提前生成 Host 入口，再在 Client 阶段只生成 browser bundle。tsdown 只消费 `lib/types` 中由前置 tsc 发射的 JavaScript。tsdown 并发构建匹配到的 workspace 成员；`apps/desktop` 的主进程 bundle 需要从工作区 devDependencies 的 `lib/` 产物内联这些包，因此在 Host 阶段之后单独一步打 bundle（[Desktop README](../apps/desktop/README.zh.md#bundled-workspace-dependencies)）。

Typert 通过 `tsconfig.host.json` 分析 Host 类型，在包编译之前生成 Host 反射和 Host-for-Client Remote 声明。仅源码的 [`generate-typert.ts`](../scripts/generate-typert.ts) 阶段拒绝依赖构建产物的工作区导入，包括经由依赖回到生成声明的元数据依赖。Host tsdown 转换源码装饰器，但不重复生成元数据；Client tsdown 同样使用已有元数据。`pnpm run typecheck` 生成元数据，按 reference 顺序编译 Host 与 Client 包，并在每个 aggregate 的包编译完成后以 `tsc -b` 检查它。该命令跳过 native addon、bundle、Web 和 client build record。`lint`、`lint:fix` 与 `doc-typecheck` 通过 `compile-referenced-projects.ts host-contracts` 准备元数据与 Host 包声明；生成失败时不启动依赖它的编译。这些仅生成声明的命令不更新运行时 bundle；启动或测试构建产物之前应运行 `build:artifacts`。 文档围栏用 `ts` 表示 Host API，用 `ts client` 表示 Client API；检查器使用各自的聚合选项与包引用分别编译两侧。

默认情况下，`pnpm run build` 与 `build:artifacts` 会内联根包版本、七位源码 commit，并在 Git 报告本地变化时内联 dirty 标记。除非指定了具名构建配置，否则还会继承调用方提供的其他 `DSH_CLIENT_*` 值。`pnpm run build:official` 选择 `official` 配置，省略本地 dirty 标记。每次产物构建成功后都会写入一份由 Git 忽略的记录，把精确公开值与 Vite 输出及动态 client bundle 绑定。发布打包和已构建 Web 测试会拒绝缺少记录或被后续局部构建改动的产物。

`pnpm run dev:web` 先执行 `build:artifacts`（`--skip-build` 则复用现有产物）。设置 `DSH_BUILD_CLIENT_PROFILE=official` 可以让初次构建和后续客户端重建都使用正式配置。本次会话的所有 watcher 共享同一份版本、Git 状态和解析后的构建配置。由于 watcher 会重写客户端产物，`dev:web` 不校验完整构建记录。

`pnpm run build --profile local` 显式选择本地客户端品牌，保留仓库版本、commit 与 dirty 元数据，并丢弃继承的客户端标题及其他公开覆盖值。`build:official` 保留其精确的官方值。[Desktop 打包](../apps/desktop/packaging/README.zh.md#configuration-and-local-builds) 按签名模式选择 profile。

静态分析和测试通过 base 的 `paths` 映射把工作区 import 解析到 `src`，且必须在干净树上通过；消费构建产物 `lib/` 的门禁显式声明该依赖。生成的 Host-for-Client Remote 声明是有意设置的例外：公共 `typecheck`、`lint` 和 `doc-typecheck` 命令会先生成这些声明，而内部 `*:contracts-ready` 脚本假定调用它的公共命令或调度器门禁已经依赖 Typert 约定生成阶段或完整构建。

业务服务在 Host 使用 `@Remote` 或 `@RemoteScope` 声明可调用方法；Host 构建生成 Host-for-Client 类型与运行时贡献，Client 的 `api-remotes` 组合加载这些贡献并挂到 `ctx.remote` 与作用域 `agentCtx.remote` namespace。两侧的生成产物、装配关系、SRC 开发回退和 Web 构建顺序见 [API Gateway](api-gateway.zh.md)。

如果相关的本地检查需要使用构建后的包产物，请先构建一次：

```sh
pnpm run build
```

`pnpm run hygiene` 包含 `publint`（用构建出的 `lib/*.js` 文件校验包入口点）和 `verify-node-next-types`（用一个临时的 NodeNext 消费方校验构建出的声明文件）。新 worktree 在 `pnpm run build` 运行之前没有打包的 JS 和声明文件；普通提交和推送无需构建，除非所选检查会使用这些产物。


### 环境变量

真实的 DeepSeek 适配器和需要密钥的 agent 演示从环境变量或仓库根目录一个被 gitignore 的 `.env` 文件读取凭证：

```sh
DEEPSEEK_API_KEY=sk-...
DEEPSEEK_BASE_URL=https://... # optional
```

`DEEPSEEK_BASE_URL` 可选，默认为公开 API。e2e 与 Web 的 Vitest 配置，以及 `DSH_SNAPSHOT=record` 时的快照配置，会自行加载根目录 `.env`；而从仓库根目录启动的 `pnpm dsh` 和 `pnpm run demo:ptc` 会把它当作项目 `.env` 读取，项目 `.env` 不能设置 `DEEPSEEK_BASE_URL`，因此这些启动需要导出该变量，或把它写入 `$DSH_HOME/.env`。请勿提交真实凭证。未设置 `DEEPSEEK_API_KEY` 时，真实 API 的 e2e 套件会自动跳过。

### Git 集成

`.i18n.yaml` 记录使用 Git 默认文本合并。只有当两个分支都修改了同一标题分节中的语言特有内容时，记录才会冲突；先解决 Markdown 冲突，再重新运行 `pnpm run verify-translation-pairing --write <pair>`。如果 `pre-merge-commit` 拒绝原本能干净完成的合并，Git 会把完整结果留在暂存区但不创建提交；请修复失败后运行 `git commit`，或运行 `git merge --abort`。

lefthook 在 `lefthook.yml` 中配置，作为快速的本地检查点：

- `pre-commit` 对照暂存的配对文档 blob 校验暂存的配对记录，使用不加载项目的 `.oxlintrc.staged.json` 配置验证暂存文件，并通过一次有界重试应用 Oxlint 修复，然后检查暂存 diff 中的空白错误，在 pi-ai 提供方元数据的输入或生成文件已暂存时校验元数据，并运行 vendor manifest（元数据清单）守卫；
- `pre-merge-commit` 在 Git 创建自动合并提交前执行同样以索引为准的配对检查；
- `pre-push` 运行 `pnpm run typecheck`；该命令先不打包地生成 Typert 约定，再运行 Client TypeScript 检查，并检查两个 aggregate。

vendor manifest 守卫检查 `vendor/*/src` 下的改动是否连同对应的 `vendor/README.md` manifest 更新一起暂存，`vendor/im/*/src` 下的改动则对应 `vendor/im/README.md`。请在编辑 vendor 代码前先阅读负责该包的 README。

pi-ai 检查会在内存中重新生成预期元数据。数据过期时，检查拒绝提交，不改写或暂存文件。修改 pi-ai 依赖或生成器后，请按包内的[提供方元数据更新步骤](../packages/llm/llm-pi-ai/README.zh.md#generated-provider-metadata)操作。

除限定范围的配对和提供方元数据检查外，这些钩子有意不运行测试、快照、文档检查、构建或 `hygiene`。贡献者只运行一次[与改动行为相关的检查](../AGENTS.md#run-relevant-checks-locally)；CI 负责全量覆盖率门禁、构建产物冒烟测试，以及 Node 24.22.3、最新的 24 和 26 兼容性矩阵。本地钩子可以被跳过，也可能没有安装，因此 CI 的静态 lane 会重复空白检查：对拉取请求自它与基础分支的合并基点（merge base）以来的改动运行 `git diff --check`。

贡献者可以选择运行 `pnpm run check:all`，执行全面的本地门禁集。该命令独立于 Git 钩子，也不是对 agent 的指令。

在 CI 之外（`CI` 不为 `true`），默认 worker 数遵循[本地 worker 预算](../scripts/parallelism.ts)：门禁调度器、`build`、`typecheck`、Oxlint 与 publint 为 12，Vitest fork 与本地覆盖率为 48。`doc-sync`、`test:docs`、`hygiene` 与 `check:all` 最多同时运行 8 个门禁，CI 中同样如此。`os.availableParallelism()` 报告的是宿主 CPU 数而不是容器的 CPU 配额，因此不设上限的默认值会在共享主机上超额订阅。CI 仍使用 runner 的 CPU 数。`DSH_GATE_CONCURRENCY`、`DSH_OXLINT_THREADS`、`DSH_COVERAGE_MAX_WORKERS` 与 Vitest 的 `--maxWorkers` 可覆盖这些默认值。

`run-gates` 让 CLI 帮助生成器每次只运行一个子进程；直接执行 `pnpm run verify-cli-help` 时使用独立运行的 worker 预算。`DSH_CLI_HELP_CONCURRENCY` 可用正整数覆盖该子进程上限，并在启动前校验。每次调用仍使用独立的 `DSH_HOME` 与 `DSH_AGENTS_HOME`，超时限制仍为 30 秒。

### CI 门禁

keyless [CI 工作流](../.github/workflows/ci.yml) 将独立门禁分组到若干宽粒度 lane，并在受支持的 Node 版本上运行一组较小的兼容性检查。产物消费方在各自 lane 内等待一次 build。覆盖率分区复用按平台和运行器池隔离的文件耗时，在配置的 worker 上限内均衡工作量。在拉取请求上，[CI Windows](../.github/workflows/ci-windows.yml) 和 [CI Python](../.github/workflows/ci-python.yml) 是独立的工作流，你可以分别重新运行。必需 benchmark 在标准 GitHub 托管 Linux 上独立运行；[benchmark 运行器说明](../benchmarks/AGENTS.md)拥有路由及 job 超时。单独的真实 API 工作流按其配置的 worker 上限运行 `pnpm run test:e2e`。当前门禁和 job 清单以 [scripts/run-gates.ts](../scripts/run-gates.ts) 和工作流文件为准。

创建、推送更新或重新打开草稿拉取请求时，每次运行的首次尝试都会推迟 Linux 和 Windows 覆盖率检查、Web 快照测试以及 Windows 观察性检查。主构建、基准测试和 Python 检查照常运行。若要提前检查某个平台，请在该平台最近一次 **CI** 或 **CI Windows** 运行中选择 **Re-run all jobs**。仅重跑部分任务时，依赖这些任务的推迟项可能会运行，其他推迟项仍可跳过。

草稿的汇总检查名为 `draft Linux checks` 和 `draft Windows checks`。将拉取请求标记为可供评审时，会触发两个完整工作流，无需再次推送。若有合并冲突，请先解决冲突，GitHub 才能启动工作流。只有可供评审的拉取请求上的完整检查才能提供必需的 Linux 和 Windows 检查结果。

独立的[原生扩展工作流](../native/system/README.zh.md#development)会推迟草稿拉取请求的 macOS 构建。

托管 Linux 运行器上的 Web 快照任务会复用与 `apps/web` 中安装的 Playwright 版本对应的 Chromium 和 WebKit 二进制文件。缓存缺失时，只有推送到 master 触发的第一个分片会写入缓存。Playwright 仍会安装系统依赖和缺失的浏览器。

在托管运行器上，安装工作区依赖的 Linux 和 Windows 作业会按 lockfile 对应的 key 复用 pnpm store 缓存。共享缓存缺失时，推送 master 只会分别由 Linux 的 `node-24` 和 Windows 的 `windows-build` 写入一次；拉取请求只读取该缓存。托管 Windows 作业把 store 放在工作区卷上的 runner temp 中，持久的自托管池则继续使用自己的 store。

每次推送到 master 时，[CI master](../.github/workflows/ci-master.yml) 都会运行 Wine，并调用与拉取请求相同的 Linux、Windows 和 Python 工作流。[Python 运行时 CI](../.github/workflows/build-exe-for-python-sdk.yml) 在拉取请求上只检查 Linux x64 和 Windows x64，使用 `build:artifacts` 构建。推送到 master 时，这两个目标采用相同的构建方式，其余三个目标（Linux ARM64 和两种 macOS 架构）执行完整构建。

[Sandbox](../.github/workflows/sandbox.yml) 在搭载 Apple 芯片和 Intel 处理器的 Mac 上分别用独立任务运行全套单元测试和 Seatbelt 测试。在 Linux 上，它验证 bubblewrap 和 Landlock 的隔离效果。两个 Landlock 任务还会测试从打包生成的 tarball 安装。

每次推送到 master 或拉取请求修改 Sandbox 工作流文件时，都会触发该工作流。你也可以手动运行。同一 Git 引用上的新手动运行会取代之前的手动运行。

如果推送到 master 后的第 1 或第 2 次尝试失败或超时，[CI master retry](../.github/workflows/ci-master-retry.yml) 会请求 GitHub 在同一次运行中重跑失败或超时的任务及依赖它们的任务。手动重跑也计入尝试次数。判断某个任务是否恢复时，比较这次运行中同一任务、同一分片在各次尝试中的结果。

每次 master 推送的检查相互独立，运行器容量允许时可以并行执行。后续推送和手动运行既不会替换排队中的检查，也不会取消正在执行的检查。这一规则适用于 CI master 及其嵌套工作流、[E2E](../.github/workflows/e2e.yml)、[dsh](../.github/workflows/release.yml) 和 [vendor](../.github/workflows/release-vendor.yml) 发布演练、[Sandbox](../.github/workflows/sandbox.yml)，以及路径匹配时触发的 [Node Addon System](../.github/workflows/node-addon-system.yml)。更新拉取请求时，工作流会取消该拉取请求的旧运行。

在分支保护中，将 `windows checks passed` 设为拉取请求的必需检查。两个 `windows-coverage` 分片都必须成功，且 `windows-coverage-report` 必须确认每个文件的覆盖率都已达标。分片和报表均无需单独设置分支保护规则。Windows 观察性步骤失败不会阻止合并。

[CI standby](../.github/workflows/ci-standby.yml) 每天定时检查两次自托管运行器池，不随推送触发。不带凭据的依赖布局检查和 dsh/vendor 打包演练仅在 `DSH_CI_FAILOVER_LINUX=selfhosted` 且事件为受信任的 master 推送或同仓库、非 fork、非 Dependabot 拉取请求时使用 Linux 自托管池。手动演练和发布仍使用托管运行器。运行器选择和容量限制见[故障切换手册](../.agents/notes/implemented/process/2026-07-26-ci-failover-runbook.zh.md)。

### 日常命令

根目录的[贡献者说明](../AGENTS.md#commands)概述常用命令，[`package.json`](../package.json) 与 [scripts/run-gates.ts](../scripts/run-gates.ts) 则负责当前脚本和门禁清单。请选择覆盖变更表面的最小检查集。文档变更使用 `pnpm run doc-sync`；包公开行为变更还需更新所属 README 或 JSDoc，而基于构建产物的检查需要先运行 `pnpm run build`。

### Profile 运行

从源码 checkout 运行这些演示前，请单独执行仓库构建：

```sh
pnpm run build
```

单次运行的 Headless coding agent 需要环境变量或仓库根目录 `.env` 中的 `DEEPSEEK_API_KEY`：

```sh
pnpm dsh --profile headless "summarize this workspace"
```

PTC 演示使用 Headless 默认的 `run_code` 接口。需要直接调用工具时，请给 `dsh headless` 传入[原生工具补丁](user/develop/basic/tool.zh.md#headless)。

```sh
pnpm run demo:ptc -- "summarize this workspace"
```

### 应用命令

Web 与 Desktop 共用同一对命令。`start:*` 启动上一次 `pnpm run build` 或 `build:artifacts` 的产物；`dev:*` 先执行 `build:artifacts` 再启动。Web 还会在源码修改时持续重建 client bundle，因为它的 Host 从源码运行，而浏览器加载的是构建产物：

```sh
pnpm run start:web       # serve built Web artifacts through the source launcher (the same launch as pnpm dsh web)
pnpm run dev:web         # build, serve, and rebuild Web client bundles on source edits
pnpm run start:desktop   # launch built Desktop artifacts
pnpm run dev:desktop     # build, then launch Desktop
```

Web 命令后面的参数会传给 `dsh web`，例如 `pnpm run dev:web --no-open --port 3081`；`dev:web` 还接受 `--skip-build` 复用现有产物树，以及 `--no-serve` 只运行重建 watcher、配合别处启动的服务器。`dev:web` 这条脚本自带 `--poll[=ms]`，它把 tsdown 与 vite 的 watcher 切换为轮询，编译器的 watcher 只有用 `typescript6` 时才轮询：在不投递文件事件的挂载上，原生编译器只会输出一次 `lib/types`，所以在那里请设置 `DSH_LEGACY_TYPESCRIPT_COMPILER=1`。如果 `typescript7` 在 watch 模式下把未跟踪的 `.js`、`.d.ts` 或 map 文件留在某个包的 `src` 目录里，直接删除即可。要测试 [Client 包隔离](../packages/client/modules/README.zh.md#script-isolated-packages)，每个 Loader 条目传一次 `--isolate <entry-id>[:mode]`。只写条目 id 时使用 `script`；`--isolate=ui-schedule:style` 仅限制样式作用域，`scriptandstyle` 同时启用脚本和样式隔离。临时 overlay 作为最后一个 `--patch` 传入；找不到条目时会记录 `patch: entry "<id>" not found`，不应用该补丁。Web 与 Desktop 命令都使用正常的 Harness home；[Desktop README](../apps/desktop/README.zh.md) 说明 Desktop 何时继续使用本地开发 home。根目录 `Makefile` 以 `make web`、`make dev-web`、`make desktop`、`make dev-desktop` 和 `make build` 命名同一套命令；`ARGS='--no-open'` 用于转发参数。

`pnpm dsh`、`start:web` 和 `dev:web` 以 `--heapsnapshot-near-heap-limit=1` 和 `--report-on-fatalerror` 启动源码启动器。进程耗尽 V8 堆时，会在堆接近上限时写入一个 `Heap.*.heapsnapshot`，并在中止时写入一份 `report.*.json` 诊断报告；两者都位于仓库根目录，并已被 Git 忽略。为数 GB 的堆写入快照会阻塞进程数十秒，需要堆之外的空闲内存，占用的磁盘空间与堆大小相当；可在 Chrome DevTools 的 Memory 面板中打开。两个文件都包含进程内存，其中有 `DEEPSEEK_API_KEY` 等凭据和会话内容，因此只应保存在可信机器上，不要附加到 Issue 或聊天中。

### TODO 标记

请使用以下三种注释标签之一标记代码中的已知问题，按紧急程度排序：

- `FIXME`：应当阻塞新版本发布的问题。除非评审者明确同意该更改可以合并，否则发布版本不应包含未解决的 `FIXME`；
- `TODO`：应当尽快修复的问题，等资源到位即可处理；
- `XXX`：也许某天会修复的问题，优先级最低，不作承诺。

请选择与紧急程度匹配的标签，让浏览代码的人一眼分清「发布阻塞」和「有空再说」。

<a id="documenting-types-verbatim-ts-type-equiv"></a>

### 逐字记录类型定义（`ts type-equiv`）

[子系统](subsystems/README.zh.md)页面会把与源码等价的声明及其原始 JSDoc 一并粘贴，让读者看到确切类型定义和源码约定。为防止粘贴内容在源码变化时漂移，请将其围栏为 ` ```ts type-equiv `（而不是 ` ```ts `），并在 `scripts/type-equiv.manifest.json` 中登记它镜像的源文件和符号：

```json
{ "doc": "docs/subsystems/session.md", "symbol": "SessionEvent", "source": "packages/core/session/src/types.ts" }
```

`pnpm run verify-type-equiv`（`doc-sync` 的一环）随后通过 TypeScript 解析器从源码提取该符号的声明及其附带的 JSDoc，并断言代码块同时匹配两者。对于不应把实现体写进目录的类，请使用 ` ```ts public-api ` 并设置 `"projection": "public-api"`；门禁检查的投影会保留公共字段、构造函数、访问器、方法以及类和成员的原始 JSDoc，同时省略实现体和私有或受保护成员。比对会忽略空白和非 JSDoc 注释，但要求保留每条原始 JSDoc（包括成员文档），让读者同时看到源码约定和确切类型定义。该门禁按文档、符号和投影，在主块与 manifest 条目之间强制 1:1 对应；只有当配对 `.zh.md` 块的完整受跟踪围栏序列与其无后缀兄弟文件按字节一致且顺序相同时，才会复用后者的条目。`doc-typecheck` 对可编译围栏应用同一派生规则，同时跳过两种源码等价围栏的编译，并将其排除在 opt-out 比例的计算之外。版本目录早于根包版本的升级指南已冻结，其中的示例不参与当前 API 的编译检查。当你改动一个已记录的类型声明或其 JSDoc 时，门禁会失败直到你更新粘贴内容；当你增删一个主块时，请在同一个变更里更新 manifest。
