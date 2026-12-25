---
description: "为受保护的 API 地图提取源码证据，不加载被分析检出的代码。"
kind: "package-library"
---

# API Extractor

[English](README.md) | 中文

## 概述

API Extractor 从 Typert 的 Host 和 Client 分析结果中提取受保护的 API 地图所需的证据。它筛选 API 声明和调用方，记录框架操作，并导出生成器已确定的 Remote 关联。它不创建 TypeScript Program，也不执行被分析检出目录中的代码。

## 目录

- [使用本包](#use-this-package)
- [开发备注](#dev-note)
- [已知限制与后续工作](#known-limitations)

<a id="use-this-package"></a>
## 使用本包

在仓库运行 `pnpm exec tsx scripts/export-api-evidence.ts --root <checkout> --out <directory> --format preview`。提取器分析完整工作区，分别写出两端的关系图、官方 profile 组装配方及附文件摘要的清单。清单记录 `source.commit` 和 `source.dirty`，单文件 JSON 记录 `commit` 和 `dirty`。精确提交导出须传 `--commit <HEAD>`：Git HEAD 必须一致，且写入前会拒绝已跟踪或未跟踪的工作区修改。不传 `--commit` 时仍可导出本地工作区，并将未提交修改标为 dirty。忽略的文件不计为脏工作区。按包筛选在提取后进行。配方出错时标明组装不可用，仍保留两端关系图。

<a id="dev-note"></a>
## 开发备注

这个普通 npm 工具库从编译后的根入口导出 `extractApiEvidence`、`PreviewSnapshot` 和 `readOfficialAssembly`，并为工作区工具保留源码透传入口。它不注册 Cordis 插件。[版本 8 声明](src/source-evidence.ts) 用 `surfaceVersion: 1` 标明已采集书写签名、JSDoc 和同端类型引用。扫描器区分同一符号的类型和值，在一个 Program 内合并重载及声明扩展，不按名称跨 Program 合并符号。

`signatureLinks` 的每一项都把 `signature` 中的一个类型名连到同端 `typeRefs` 中的声明。位置从打印后的签名开头按 UTF-16 码元计算，不含结束位置。重复引用各有独立区间，导入别名指向原声明。没有区间的旧版导出不支持从签名内跳转。

枚举签名包含成员名称和类型检查器能确定的常量值，包括隐式编号。提取器不执行初始化表达式；不能确定的值保留表达式，含函数体或类实现时标为 `<computed>`。以 `unique symbol` 为键的计算属性按所引用符号的声明文件和作用域比较，不使用类型检查器的临时编号。

[Host](src/api-export/host.ts) 和 [Client](src/api-export/client.ts) 入口标定各端关系图的 API 声明。[关系图筛选](src/api-graph.ts) 保留无人调用的公开 API 成员，沿源码目标、编译器候选及签名来源收集依赖；不会因尚未证明运行时执行而排除扫描到的分支或函数体。没有标定入口的端保留未筛选的扫描结果。`remotes.mapProxies()` 为每个 Client 代理提供对应的 Host 调用定义和可定位的实现。

`analyzeSources(apiProjection)` 请求 [Generator](../generator/README.zh.md) 沿服务的公开属性和取值器展开嵌套对象，对其他领域只展开直接成员。只出现在参数、返回值或类型实参中的类型不作为入口。[提取规则](src/source-facts.ts) 根据实际调用的成员识别框架方法。调用类型为 `Context['emit']` 的回调不代表发送了事件。

服务读取取决于访问的是哪个服务，不要求方法名或调用签名唯一。`ctx.logger[level]()` 和 `const { logger } = ctx; logger[level]()` 即使无法确定具体方法，也都读取了 `logger`。已确定的服务读取与框架操作并存，包括插槽注册和 Remote 事件监听。Context 的 `fiber` 和 `invocation` 是框架直接提供的属性，不是服务。如果服务键本身有歧义，提取器不指定某个服务。

对象形式的 `inject` 值是拦截配置，每个声明的键都表示必需依赖，包括值为 `false` 的键。可选标记来自 `ctx.get()` 和可选服务访问，不来自 inject 配置值。

Client 入口同时标定 `SlotCore.register` 和 `SlotRegistry.register`。两者共用签名，其他值仅复用该签名不算注册 Slot。工厂注册和渲染按明确标定的调用签名识别，不包括嵌在参数中的回调。

`callVersion: 1` 中的 `target` 指向编译器解析的源码被调声明，`signatureTarget` 指向另一签名来源，不计为第二次调用。两者都可以建立源码／类型依赖，不证明运行时实现调用。可调用属性初始化表达式的引用关系保留，共用函数类型的属性保持不同身份。没有独立声明的映射属性定位到所属类型，不虚构成员声明。`typeof createStore` 等类型查询只记引用，不计调用。

对每个保留的类型，`typeUses` 列出本端 Program 工作区源码中的显式使用位置，包括调用图之外的普通函数。导入、导出、类型标注、继承与实现、类型查询、值引用和能解析的 JSDoc 链接分别记录。使用位置不包括生成的声明、测试、外部依赖及仅由表达式推断的类型，也不会增加调用边。

<a id="known-limitations"></a>
## 已知限制与后续工作

- 调用链包括合并声明各部分引入的继承成员和可调用 API 属性的签名。共用签名只能确定类型，不能确定运行时实例。计算得到的或外部目标可能仍未知。不通往其他标定操作的内部实现分支不保证保留。
- 关系图是基于类型的源码证据，不是可执行控制流。编译器能解析的关系不因赋值、条件选择、回调或工厂返回值而删除；提取器不判断运行时对象身份或执行次数。
- API Map 是信息性提取，不是工作区类型检查或源码导入稳定性门禁。未映射的工作区入口可能保持未解析；磁盘构建声明不作为源码声明或调用目标导出，但这类依赖仍可能影响检查器中的类型。要求严格源码导入的消费方使用 Generator 的 `rejectBuildOutputs` 选项。
- 注册或注入选项字面量中的计算键可能覆盖此前字段，但分析尚未处理这种覆盖；此类对象导出的插槽键和依赖键可能是错误的确定值，需要人工核验。
- 容器表示词法源码归属，书写的构造调用和继承保留结构关系；字段及回调函数体不意味着合成的构造器执行边。
- 签名引用可指向同一 Program 导入的工作区类型，无需扫描依赖的实现体。内置 Context 服务按声明识别，一次反射调用可以同时读取服务并提供另一个键。
- Remote 挂载可以追溯直接导入、字面量循环清单或直接调用函数声明时经其一层参数转发的生成声明。Const 函数 helper 和其他转发形式不能据此确定贡献文件。Context 继承的类型若对标记的命名空间表有唯一的键重映射，就据此给出候选服务名，不证明运行时已启用。映射有歧义或无法识别时不给出规则。
- 只有显式组的配置数组才保留子条目，其他配置值用不透明标记代替。配方拒绝文件路径插件和未明确组属性的数组覆盖补丁。
- 配方不求值条件、不查找运行时提供者、不预测任意值，也不含环境和 home 补丁。它包括随产品提供的 profile 模板，不包括另行派生的 Desktop profile 或 preset 内部配置。
