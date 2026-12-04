# Agent Note: 经由单一入口选择 TypeScript 编译器，默认使用 TypeScript 6

Status: implemented

[English](2026-11-28-typescript-7-native-compiler.md) | 中文

## 问题

TypeScript 6 编译器很慢。以它的耗时为 100%，原生编译器在 12 核上冷跑一次 `pnpm run typecheck` 只要 15% 到 19%，冷跑一次 `pnpm run build` 只要 20% 到 25%；改动一个被广泛导入的包之后，pre-push 钩子执行的增量 `typecheck` 只要 29% 到 41%。TypeScript 6 的 build mode 只把一个 project 与其直接 reference 的声明作比较，所以经由 `paths` 或传递 reference 用到被改动包的 project 会被当作已是最新：同一处这样的改动，曾有数百到数千条诊断直到下一次冷构建才报出来。

TypeScript 7 原生编译器同时解决这两个问题，但它的包里没有 TypeScript 6 的编译器 API。仓库中约七十个文件为这套 API 导入 `typescript`，Typert、类型感知的 lint 插件和编辑器也是如此。tsrs 是 TypeScript 7 的 Rust 移植，速度更快，内存约为 TypeScript 6 的一半，但它是第三方实现，它与官方编译器是否一致必须靠校验确认，不能想当然。两者都还是预发布版本。所以在任何机器更换编译器之前，仓库必须先支持全部三个：构建必须能够使用其中任意一个，任意两个必须能够相互比较，代码必须经过两个 TypeScript 大版本的检查，而没有配置的机器仍按原样编译。何时更改这个默认值另行决定。

## 决定

**三个可互换的编译器。** `DSH_TYPESCRIPT_COMPILER` 指定命令行编译使用的实现，在任何机器上都可以设置：`typescript6` 是 `typescript` 依赖里的 JavaScript 编译器；`typescript7` 是官方的原生编译器，以这个名字安装，是精确别名 `npm:typescript@7.1.0-beta`；`tsrs` 精确锁定在 `7.1.0-beta.tsrs5`。官方编译器锁定在这个预发布版本，是因为 tsrs 复现的正是它，两个版本一起升级。每个调用方都用同一组参数启动所选的实现，没有任何调用方判断它的名字。选择只来自环境变量，没有命令行 flag，所以 `typecheck`、`build`、`dev:web`、包脚本和 pre-push 钩子遵循同一项选择。

**默认使用 TypeScript 6，另设一个实验开关。** 下面三条规则中第一条适用的决定用哪个编译器：

| 规则 | 条件 | 编译器 |
|---|---|---|
| 1 | `DSH_TYPESCRIPT_COMPILER` 已设置且不为空 | 它指定的实现；名字不在下面那张表里时报错 |
| 2 | `DSH_EXPERIMENTAL_TYPESCRIPT_COMPILER` 为 `1` | CI 机器（`CI=true`）用 `typescript7`，其他机器用 `tsrs` |
| 3 | 两者都没有 | 每台机器都用 `typescript6` |

两个变量都没有设置时，每台机器启动的仍是安装原生编译器之前的那个编译器，编译器参数和步骤顺序也相同，发布的产物不变。`DSH_EXPERIMENTAL_TYPESCRIPT_COMPILER` 是实验开关，沿用仓库里布尔变量的约定：未设置或为空是关，`1` 是开，其他取值报错，规则 1 适用时也是如此。开关打开时，CI 机器用官方编译器，其他机器用 tsrs，它速度更快，内存约为 TypeScript 6 的一半；GitHub Actions 的每个 job 都带 `CI=true`，自托管 runner 也一样。这个开关只在 `DSH_TYPESCRIPT_COMPILER` 没有指定编译器时替它选一个值：解析编译器的那条命令把结果写进这个变量，决策之后没有任何代码再读取开关。下面关于原生编译器的测量数据，只在开关或名字选中它们时适用。

**编译器只有一个入口、一张表和一处决策。** [typescript-compiler.ts](../../../../scripts/typescript-compiler.ts) 为每个包脚本、工作流和仓库脚本启动编译器，并原样传递编译器参数。命令文本通过 `tsc-compat` 命令使用它：包脚本里写 `tsc-compat -b`，终端、工作流、钩子和 shell 脚本里写 `pnpm exec tsc-compat -b`；仓库脚本则导入这个模块。这个命令由 [scripts/tsc-compat](../../../../scripts/tsc-compat/package.json) 提供，它是根包的一个本地依赖：pnpm 会把根包的命令放进每个工作区包脚本的 `PATH`，所以同一个名字能用于每个包。这个命令是 pnpm 为根包生成的 shim，在 Windows 上是 `.cmd` 文件，所以包脚本与 `pnpm exec` 在各平台上启动它的方式相同。入口不追加 `--checkers` 或 `--builders`：TypeScript 7 的诊断可能随 checker 数量变化，所以每次运行都使用编译器的默认值。它的表里每个实现一行，写明这个实现如何启动，以及由哪个编译器对它做交叉检查：

| 实现 | 安装包 | 启动器 | Node 选项 | 轮询 watch 选项 | 交叉检查 |
|---|---|---|---|---|---|
| `typescript6` | `typescript` | `tsc` | `--max-old-space-size=8192` | `--watchFile fixedPollingInterval --watchDirectory fixedPollingInterval` | `typescript7` |
| `typescript7` | `typescript7` | `tsc` | 无 | 无 | `typescript6` |
| `tsrs` | `tsrs` | `tsrs` | 无 | 无 | `typescript6` |

`resolveCompilerSelection` 是唯一的决策。它套用这三条规则，返回实现以及选出它的来源：名字、实验开关或默认值；`resolveCompiler` 只返回其中的实现。没有别的代码读取 `CI` 或实验开关来决定用哪个编译器，也没有别的代码按实现的名字分支。一条命令只在开始时解析一次，并把结果写进自己的环境变量。之后每个要编译的步骤按表中的那一行启动这个实现，不再套用任何规则；在这条命令内部运行 `tsc-compat` 的包脚本解析出的是同一个名字。[build.ts](../../../../scripts/build.ts) 的命令，即 `typecheck`、`typecheck:cross-check`、`build`、`build:artifacts`、`build:check` 和 `build:official`，还会在第一个步骤之前打印结果，例如 `typecheck: TypeScript compiler typescript6 6.0.3`，编译器由实验开关选出时，打印的那一行会写明该开关；其他会编译的命令自己都不打印这一行，例如为 watcher 解析编译器的 `dev:web`、`lint` 与 `doc-typecheck` 的声明准备，以及运行 `tsc-compat` 的包脚本。产物类型，即 client build profile 或 `dev:web` 的 watcher，不参与编译器的选择。

**用另一个 TypeScript 大版本做交叉检查。** 一次构建只用一个 TypeScript 大版本，而两个大版本各自会报出对方不报的诊断。表的最后一列为每个实现写明另一个大版本的官方编译器。`pnpm run typecheck:cross-check` 先解析出这台机器上构建所用的编译器，再用这一列里的编译器做类型检查，步骤与 `typecheck` 相同；这个选项是显式的，只对类型检查这个作用域有效，除此之外不增加任何对编译器名字或 `CI` 的判断。PR 工作流在必需的 job `node-24-typecheck-cross-check` 中运行这条命令。该 job 在 `node-24-build` 通过之后开始，并在干净的检出上编译，因为另一个大版本不接受构建产物里的增量状态。出于同样的原因，在开发机上这条命令会编译每个 project，它之后的那次构建也是如此。这个 job 的步骤逐个运行，这样编译器就不会读到另一个 face 正在重写的共用声明文件。这个 job 里不写任何编译器的名字：在 runner 上构建所用的编译器决定由哪个编译器来检查。

**一个仓库变量切换全部工作流。** 每个工作流文件都把仓库变量 `DSH_EXPERIMENTAL_TYPESCRIPT_COMPILER` 作为实验开关传给自己的 job，没有任何 job 另设这个开关或写编译器的名字，所以 CI 整体更换编译器。变量未设置时，每个工作流都用 TypeScript 6 编译，交叉检查的 job 用官方 TypeScript 7 编译器检查。设为 `1` 时，每个工作流都用官方 TypeScript 7 编译器编译，包括 Windows、`master` 和发布的工作流，交叉检查的 job 用 TypeScript 6 检查。这两种状态都不需要修改工作流，以后更改默认值也不需要。每个文件都带这一行，不论它的 job 是否编译：这样不需要判断哪些工作流会编译，可复用工作流也不会继承调用方的环境变量。[ci-workflow.spec.ts](../../../../scripts/ci-workflow.spec.ts) 会拒绝没有这一行的工作流文件，也会拒绝另设这个开关或写了编译器名字的 job；确实要用某个特定实现编译的 job，在同一个改动里修改这条断言。

这个入口是必需的，而不只是为了方便。`typescript` 与别名包都声明了 `tsc` 命令。pnpm 先按 manifest 中的包名、再按版本处理这个冲突，所以根目录的 `node_modules/.bin/tsc` 是 7.x 的启动器，而自己声明了 `typescript` 的八个工作区包保留 6.x 的启动器。于是同一条 `tsc -b`，写在根脚本里用 TypeScript 7 编译，写在 `apps/desktop` 或 `native/system` 的脚本里用 TypeScript 6 编译，并且不报任何错误。[verify-typescript-compiler.ts](../../../../scripts/verify-typescript-compiler.ts) 是 `pnpm run hygiene` 的一个检查项，它拒绝工作区包脚本、CI 与钩子的命令块、shell 脚本和源码字面量中绕过入口的编译器调用。唯一列出的例外是 Wine 门禁按路径启动的 TypeScript 6 启动器。在命令文本里，它还拒绝指向入口模块的路径：这个模块不是命令，被当作命令运行时会报错退出。`typescript` 不再是 6.x、`typescript7` 或 `tsrs` 与各自的精确版本不一致，或者已安装的 tsrs 在 `tsrs.typescriptVersion` 中声明的不是已安装的 `typescript7` 版本时，它同样失败。已安装的 Oxlint 达到 1.92.0 时它也会失败：从这个版本起，只要安装了 tsrs，Oxlint 就用它的 `tsrs-lint` 命令取代 oxlint-tsgolint 作为类型感知规则的后端，这会在没有任何决定的情况下把 CI 的 lint 换到 tsrs 上。

**任意两个编译器的比较。** `pnpm run verify-compiler-parity <compiler> <compiler>` 用指定的两个实现分别从干净的产物状态构建两个 face，并统计两者相同与不同的数量：对每个编译步骤，比较结果和诊断；对每个产物文件，比较文件名和字节。`--outputs names` 只统计字节不同的文件而不要求它们一致，用于写出的文本按设计就不同的一对实现。每条会编译的命令运行的都是同一组编译步骤，不论在哪台机器上、产物是哪种类型，区别只在于选择的实现，所以对一对实现比较一次就覆盖了它们全部。该命令按名字启动两个实现，与环境选择了什么无关；它会删除构建产物，所以共用 `lib/` 的聚合都不运行它。在本仓库上，`typescript7` 与 `tsrs` 在全部四个步骤和全部 15,364 个产物文件上逐字节一致；`typescript6` 与它们各自在步骤结果、诊断和文件名上一致，有 9,524 个文件的字节不同。

**门禁、Typert 和测试继续使用 TypeScript 6 的 API。** 这个选择只覆盖命令行编译。[verify-node-next-types.ts](../../../../scripts/verify-node-next-types.ts) 属于门禁，始终按名字启动 `typescript6`。它的临时消费方工程与仓库不共享增量状态；它把 434 个工作区包链接进 `node_modules` 并设置了 `preserveSymlinks`，所以每条链接路径都是一个不同的文件。TypeScript 6 在加载时按包名和版本去重，每个包只沿一条路径往下走：4,910 个文件，0.85 GB。TypeScript 7 编译器在解析完所有路径之后才去重：官方编译器为 3,102 个真实文件加载了 1,366,998 条路径，需要 62.6 GB，耗时约为 TypeScript 6 的 17 倍；tsrs 需要 46.5 GB，耗时约为 6 倍。Wine 门禁（[wine-windows-gates.sh](../../../../scripts/wine-windows-gates.sh)）也始终用 `typescript6` 编译，不论环境选择了什么：它把这个名字导出给它运行的包编译步骤，并按路径启动 TypeScript 6 的启动器做 aggregate 检查。以后让门禁使用的编译器 API 也可以选择时，会再增加一个变量和一个只放门禁共用部分的小模块；这次改动为什么不做，见下面被否决的迁移方案。

**增量状态。** `typescript7` 与 `tsrs` 互相接受对方的 tsbuildinfo 文件，写出的产物也相同，所以同一个检出可以在两者之间切换而不需要清理。`typescript6` 与它们不共享增量状态：切换到它或从它切换走之后，第一次构建会重新编译每个 project。这一点是被接受的；不同 TypeScript 大版本之间的构建状态兼容不是目标。

**内存。** `typescript6` 带着表中那一行的 8 GiB V8 堆上限运行。原生编译器不在 V8 堆上运行，仓库也不为它们设置任何 Go 运行时变量。`GOGC=50` 那一列属于下面一条被否决的默认值。

| 12 核，冷跑 | TypeScript 6 | 官方 7.1 | 官方 7.1，`GOGC=50` | tsrs |
|---|---:|---:|---:|---:|
| `pnpm run typecheck` | 100%，8.3 GiB | 19%，12.9 GiB | 21%，10.9 GiB | 15%，4.5 GiB |
| `pnpm run build` | 100%，11.5 GiB | 25%，13.4 GiB | 27%，10.8 GiB | 20%，7.0 GiB |
| Host aggregate 检查 | 100%，5.9 GiB | 28%，8.8 GiB | 28%，6.6 GiB | 18%，2.1 GiB |
| Host 包编译 | 100% | 11% | | 6% |

耗时是同一条命令在同样的核数上用 TypeScript 6 时耗时的百分比。内存是进程树的峰值。

**`dev:web` 的类型阶段。** 该阶段以 watch 模式运行所选的编译器，即 `-b tsconfig.client.json --watch --preserveWatchOutput`。带 `--poll` 时（`dev:web` 这条包脚本自带它），它追加所选实现在表中那一行的轮询 watch 选项：`typescript6` 像以前一样轮询；原生编译器拒绝 `--watchFile` 和 `--watchDirectory`（TS5072），自己也没有轮询选项，所以仍用原生 watch。因此在不投递文件事件的挂载上，原生编译器只输出一次 `lib/types`，之后不再输出，并且没有任何代码去检测或绕过这种情况；默认的 `typescript6` 在那里会轮询。`typescript@7.1.0-beta` 在 watch 模式下，曾在一次还原多个文件之后偶尔把某个包的产物写进它的 `src` 目录；这些文件在 `git status` 中表现为未跟踪的 `.js`、`.d.ts` 和 map 文件，可以直接删除。

## 考虑过的替代方案

**把 `typescript` 升到 7，TypeScript 6 的 API 改由 `@typescript/typescript6` 提供。** 暂不采用。7.x 的包只导出版本号和新 API 的子路径：没有 `./bin/*`，没有 `tsserver`，也没有 TypeScript 6 的 API。`@deepseek-ai/dsh-typert-generator` 把 `typescript: ^6.0.3` 作为运行时依赖发布。`eslint-plugin-sonarjs` 依赖 `typescript`，范围是 `>=5 <6.1.0`；它引入的 `ts-api-utils` 的 peer 范围接受 7.x，但在运行时调用 TypeScript 6 的 API，于是这个范围满足而插件损坏。`tsdown` 与 `rolldown-plugin-dts` 声明的可选 peer 是 `^5.0.0 || ^6.0.0`，`tsconfck` 是 `^5.0.0`。等这些 peer 接受 TypeScript 7 之后，这是长期方向。

**在这次改动中把门禁迁到 TypeScript 7 的 API。** 不采用，理由有四条，都是把全部门禁接到官方 7.1 的 API 之后测得的。聚合的收益很小：`hygiene` 的耗时是用 TypeScript 6 时的 65%，`doc-sync` 是 99%，因为两者各自在等一个不使用 TypeScript API 的检查项，而编译快了四到五倍。没有一个消费方能原样使用新 API：这次测量依赖约 1,700 行适配代码，它把 TypeScript 6 的调用翻译成新 API，在 API 客户端的节点原型上重新定义属性，并依赖该客户端的内部结构；按新 API 改写之后的消费方有多快，没有测过。迁移之后仍然需要 TypeScript 6：打印需要它，因为 7.1 的 printer 没有选项和 emit flags，改用它会重写四个已纳入版本控制的生成文件；用调用方的 host 展开配置、`convertCompilerOptionsFromJson`、定义查找和 `matchFiles` 需要它；在运行时加载 `typescript` 的第三方包也需要它，例如文档站构建中的 `vue/compiler-sfc`。Typert 产物的成员顺序会变：235 个生成文件中有 66 个只差顺序，但顺序在 14 个联合和 105 个对象 schema 上有运行时含义，而会话回放、浏览器快照和覆盖率门禁都没有在这些产物上运行过。构建整个 face 的 program 却只读取少量文件的门禁快了 1.3 到 5.5 倍，是以后迁移的候选，每个门禁单独一个改动；那些适配代码不应合并。

**不加配置时 CI 用 TypeScript 6、其他机器用 TypeScript 7。** 不采用。它改变了每一台什么都没设置的本机所用的编译器：本机构建写出的文本会与 CI 构建并发布的不同，占用的内存也更多。这次改动让编译器可以选择、可以比较，不改任何默认值；何时更改默认值另行决定。

**这次就把 CI 换到官方 7.1 编译器。** 目前不采用。两个原生编译器都是预发布版本，它们写出的文本在 15,364 个文件中有 9,524 个与 TypeScript 6 的产物不同，而让编译器可以选择这件事不应该顺带改变 CI 构建和发布的内容。仓库变量可以把全部工作流换到官方编译器而不改代码；要更改每台机器的默认值，改的是一个常量。

**只把开关传给 PR 工作流。** 不采用。这样 PR 用一个编译器检查，而 `master` 和发布用另一个编译器构建。CI 要一起更换编译器，发布构建也在内。

**禁止在 CI 机器上使用 tsrs。** 不采用。默认值是 TypeScript 6，实验开关在 CI 机器上选的是官方编译器，所以只有在 job 的配置里用 `DSH_TYPESCRIPT_COMPILER` 指定了 tsrs，CI 才会用 tsrs 编译，而那是一处明确的、经过评审的改动。禁止它要再加一条按环境的规则和一条报错路径，防的却是一个有意做出的选择。

**按场景或按 client build profile 设规则。** 不采用。这种做法另设一张场景表，分 CI、production 和 development，每个场景各有默认值、允许的集合和变量，并用官方 client build profile 识别 production。分类会越分越多；profile 决定的是 client 构建的公开取值，不表示构建是否用于发布；各个步骤还得重新识别自己的场景，环境信息于是进入执行层的分支。剩下的唯一一条按环境的规则是实验开关选出的那一对编译器，只在一处。

**给官方编译器默认 `GOGC=50`。** 不采用。它只把冷跑 `typecheck` 的峰值从 12.9 GiB 降到 10.9 GiB，耗时增加约 10%，不值得为它再加一条规则。内存不够的 job 或开发者在自己的环境里设置 `GOGC`。

**用两个编译器组成类型检查矩阵，并让 lint job 只准备 Host 声明。** 不采用。这种做法把 TypeScript 6 的类型检查移出 lint job，并改动两个现有的必需 job。交叉检查的 job 加在它们旁边，`node-24-lint` 与 `node-24-build` 保持原样。

**让 PR 的 build job 在包编译时只输出不检查。** 不采用。使用 TypeScript 6、12 核时，`--noCheck` 把 Host 包编译的耗时缩短到带检查时的 81%，把 Client 包编译缩短到 47%。检查只是被推迟，并没有消失：全部 484 个 tsbuildinfo 文件都记下了待检查的标记，下一次对这棵树做 build mode 编译时就会补做，所以 `tsc -b tsconfig.client.json` 的耗时是平时的 241%，并且不重写任何产物。web snapshot job 正是这样编译恢复出来的构建产物的：它的一个浏览器测试通过 `dev:web --skip-build` 启动编译，改完文件后只等一段固定的时间。project mode（`-p`）不受影响。

**在每个包脚本里写指向入口的相对路径。** 不采用。`node ../../scripts/typescript-compiler.ts -b` 随运行它的包所在的层级而不同，每个新的调用处都要自己推算路径，而 `tsc-compat` 在每个包里都是同一段文本。

**tsrs 的 fast 模式。** 不支持，也没有任何代码提到它。它在本仓库上没有可测量的端到端收益。

**给官方编译器更多 checker。** 不采用。`--checkers 12` 把 Host aggregate 检查的耗时缩短到默认设置时的 63%，内存为 11.0 GiB；tsrs 用默认值就只要这个耗时的 60%，内存 2.1 GiB。

**使用固定的 `GOMEMLIMIT`。** 不采用。它是软上限：低于存活堆（Host aggregate 检查约为 4.5 GiB）时，编译器不会失败，而是不停地做垃圾回收；`GOMEMLIMIT=4GiB` 让这项检查的耗时变成不设上限时的 245%。仓库不断变大，存活堆会逼近任何固定的数值。

**自己实现 `dev:web` 的类型阶段。** 先后写过两版，都被否决。第一版扫描编译器的输入文件，在构建整个类型 program 之前先构建拥有被改文件的 project，并把 tsbuildinfo 文件的修改时间回拨，使构建进行中的改动也能被编译。它在没有文件事件的挂载上也能让 `lib/types` 保持最新，并且不丢失任何改动，代价是约一千行代码和测试，以及对构建状态的改写。第二版以固定的停顿循环运行非 watch 的构建。`dev:web` 在日常工作中不如 `build` 重要，不足以成为偏离编译器标准用法的理由。

**从 NodeNext 消费方工程中去掉 `preserveSymlinks`。** 不在这次改动的范围内。去掉这个选项之后，官方编译器检查该工程的耗时只有 TypeScript 6 的 13%，内存 0.47 GiB，并能检出同样的人为植入缺陷；但需要这个门禁的所有者确认该选项没有别的用途。

## 影响

没有任何机器更换编译器。不加配置时，本机和 CI 的每条命令启动的都是 TypeScript 6，编译器参数和步骤顺序与原先相同，发布的产物不变。有两点不同：8 GiB 的 V8 堆上限原先只有 Host 编译和 aggregate 检查带着，现在每一次 TypeScript 6 编译都带；`pnpm install` 还会安装两个原生编译器。

打开实验开关或指定了原生编译器的机器，冷跑的 `typecheck` 和 `build` 用官方编译器快四到五倍，用 tsrs 更快。两者的 build mode 都核对每一个记录在案的输入，所以 pre-push 的增量检查会报出传递依赖方中的错误。一个 project 记录的输入都不比它的 tsbuildinfo 文件新时，它们的 build mode 认为这个 project 已是最新。有输入变新时，它们先核对内容，内容变了才重写产物：`package.json` 被 touch、`pnpm install` 重写了若干个 `package.json`，或者 `typecheck` 重新生成了 Typert 声明之后，下一次运行会重新核对受影响的 project，并且只重写它们的 tsbuildinfo 文件。任何构建设置一个变量就可以在三个编译器之间切换，并且有一条命令可以比较其中任意两个。

不加配置时，每个 PR 都经过两个 TypeScript 大版本的类型检查：lint job 里用 TypeScript 6，交叉检查的 job 里用官方 TypeScript 7 编译器，而每一次构建用的都是 TypeScript 6。交叉检查的 job 是 PR 必须通过的检查里唯一新增的一项：只有 TypeScript 7 才拒绝的代码（例如一条 TS2883）会让它失败，不会在默认值更改之前积累在 `master` 上；测量基线之后的十四个提交曾新增两条 TS2883 诊断。这个 job 在构建之后多占用一个 runner，把各 PR 工作流同时活跃的 worker job 在当时计划中的峰值从十五个升到十六个；当前上限由[PR CI job concurrency](2026-12-02-pr-ci-job-concurrency.zh.md)负责。

仓库变量设为 `1` 时，每个工作流都用官方 TypeScript 7 编译器编译，交叉检查的 job 用 TypeScript 6 检查。这时发布构建也由官方编译器编译：它的 `lib/types` 产物的文本，在 15,364 个文件中有 9,524 个与 TypeScript 6 的产物不同，打包出的 759 个 `.js` 文件中有五个因下文所述的辅助函数而不同。Windows 和 macOS 的 job 这时会在官方编译器没有运行过的平台上启动它；原生编译器只在 Linux x64 上运行过。web snapshot job 里启动 `dev:web` 的那个浏览器测试，这时用的是官方编译器的原生 watch，而不是轮询。lint job 里必需的 `typecheck` 以相互重叠的步骤运行官方编译器，下文所述两个 face 之间的竞争可能让它偶发失败；交叉检查的 job 步骤串行，没有这个竞争。Wine 门禁与 `verify-node-next-types` 按名字启动 `typescript6`，不跟随这个开关。

仓库现在安装了三套 TypeScript 实现，其中两套是必须一起升级的预发布版本。升级编译器之后，或者切换到 `typescript6` 或从它切换走之后，第一次构建是冷构建，因为其他编译器版本写出的 tsbuildinfo 文件会被忽略；这不需要先 clean。CI 中如果缓存 `lib/` 或 tsbuildinfo 文件，缓存键必须包含编译器及其版本。

TypeScript 7 有两处更严格，已经要求或今后会要求修改源码。它拒绝在推断出的声明中使用声明所在的包无法导入的包里的类型（TS2883）；六个测试夹具现在写明了它们的 mock 签名。对于重载调用，它给每个不匹配的实参各报一条诊断并挂在该实参上，而 TypeScript 6 只在调用上报一条，所以这种调用上方的 `@ts-expect-error` 可能不再命中。

TypeScript 7 编译器产出的 `.d.ts`、`.js` 和 map 文件与 TypeScript 6 的产物在文本上不同：引号风格、属性与联合成员的顺序、map 中的 `sourceRoot`，以及辅助函数 `__rewriteRelativeImportExtension` 多出的两个参数。在 759 个打包出的 `.js` 文件中，754 个逐字节相同，其余五个只差这个辅助函数。所以用原生编译器构建出的这些文件与默认构建出的不同。

使用官方原生编译器时，aggregate 检查比 TypeScript 6 时使用更多内存：冷跑的 `typecheck` 峰值是 12.9 GiB，而 TypeScript 6 是 8.3 GiB；冷跑的 `build` 是 13.4 GiB，而 TypeScript 6 是 11.5 GiB，因为它的每个进程占用更多内存，Host aggregate 检查是 8.8 GiB，而 TypeScript 6 是 5.9 GiB。让步骤串行（`DSH_GATE_CONCURRENCY=1`）可以把 `typecheck` 降到 8.7 GiB，耗时变为原来的 138%。

`typecheck` 的步骤顺序不变：Host aggregate 检查在 Host 编译之后开始，与 Client 编译重叠。每个编译器（包括 TypeScript 6）替换产物文件的方式都是先截断再重新写入，而拆分包的两个 face 共用 `lib/types` 文件。Host 检查以 build mode 运行，会重新核对每个 Host project，所以两个进程中的一个可能读到一个此刻为空的共用声明文件，从而报出源码中并不存在的错误。在网络挂载上强制制造重叠时，10 次运行中有 1 次以 TS2306 失败；不加干预的八十多次运行中没有失败。这个竞争在 `master` 上同样存在，重跑一次命令即可。让两项检查都在 Client 编译之后开始可以消除它，代价是冷跑变慢；没有这样做，是因为它会改变 CI 的 `typecheck` 的步骤顺序。

`dev:web` 的表现就是所选编译器 watch 模式的表现。以 `typescript6` 从保存文件到 `lib/types` 更新的耗时为 100%：在本地盘上，`typescript7` 约为 50%，`tsrs` 约为 20%；本仓库所在的网络挂载会投递同一台主机上写入产生的事件，在那里带 `--poll` 时两者分别约为 120% 和 20%，其中只有 `typescript6` 在轮询。tsrs 启动后的第一次保存，在本地盘和网络挂载上都比之后的保存晚了一百多倍才被编译，各只测了一次。`typescript6` 要等第一轮跑完才开始 watch，这一轮比原生编译器的长好几倍。

`tsc-compat` 的调用方只能依据退出码是否为零来判断：带诊断的单 project 构建在 TypeScript 6 下以 1 退出，在 TypeScript 7 下以 2 退出；崩溃时 tsrs 以 5 退出，官方编译器以 2 退出。

对于每一个编译器，在某个编译步骤运行期间保存的文件，其修改时间都可能早于该步骤写出的 tsbuildinfo 文件，下一次增量运行就会跳过它；再保存一次这个文件，或运行 `pnpm run clean`，它才会被编译。

原生 Windows 和 macOS 的构建经由编译器的启动器启动编译器；pnpm 在这些平台上安装两个原生编译器的平台包，实验开关或名字选中它们时构建才使用它们。Node 在 Windows 上不能替换自身进程，所以 `tsc-compat` 在那里把启动器作为子进程运行并转发它的退出码。原生编译器只在 Linux x64 上测量过。Host 的 reference 列表保持为仓库相对路径，约 12 KB，而 Windows 命令行的上限是 32,767 个字符。
