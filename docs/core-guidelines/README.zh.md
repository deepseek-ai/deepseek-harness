# DSH 核心准则

[English](README.md) | 中文

## 概述

编写 DeepSeek Harness 代码的规则，风格沿用 [C++ Core Guidelines](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines)。每条规则有一个稳定编号，以及 [G.1](general.zh.md#g1) 规定的各个部分。

## 分组

- [G：通用](general.zh.md)
  - [G.1：每条规则都按标准格式编写](general.zh.md#g1)
  - [G.2：避免在公共接口参数中使用回调](general.zh.md#g2)
  - [G.3：新增规则如果能用脚本检查，同时加上门禁](general.zh.md#g3)
  - [G.4：只存储状态，用函数或方法计算派生值](general.zh.md#g4)
  - [G.5：不要嵌套条件表达式，操作数保持字面量级别](general.zh.md#g5)
  - [G.6：不在基础设施中实现特定业务的诉求](general.zh.md#g6)
  - [G.7：在集成处将外部数据转换为领域类型](general.zh.md#g7)
  - [G.8：让类型无法表示无效状态](general.zh.md#g8)
  - [G.9：变更输入后，按旧值的效果分级处理](general.zh.md#g9)
- [F：前端](frontend.zh.md)
  - [F.1：布局和动画优先用 CSS 与浏览器机制，不用 JS 实时标定](frontend.zh.md#f1)
  - [F.2：把样式重算限制在交互需要改变的范围内](frontend.zh.md#f2)
- [B：后端](backend.zh.md)
  - [B.1：用生命周期事件驱动插件工作，而不是用轮询 Agent 状态的循环](backend.zh.md#b1)
  - [B.2：通过注册表注册独立条目，不要把它们列在单个插件的配置中](backend.zh.md#b2)
  - [B.3：通过属性读取已注入的 Cordis 服务，单独判断是否正在关停](backend.zh.md#b3)
- [D：数据交换](data-exchange.zh.md)
- [P：提示词](prompt.zh.md)
  - [P.1：把工具说明写进它的 schema 描述，不要写进系统提示词段落](prompt.zh.md#p1)

## 地位与范围

本准则之于 DeepSeek Harness，相当于 C++ Core Guidelines 之于 C++：它是本仓库关于“如何写代码”的编码标准，与代码实现什么功能无关。

一条规则若在代码实现其他功能时依然适用，就属于本准则。例如关于接口、类型、错误、资源所有权、并发、状态、组件结构和数据格式的规则。

业务领域规则不属于本准则。规定某个功能、子系统或产品决策必须如何运作的规则，放在拥有这条规则的文档里：包 README、[子系统页面](../subsystems/README.zh.md)或 [Agent Note](../../.agents/notes/README.zh.md)。针对某类产物已知缺陷的审查规则见[防御性模式](../defensive-patterns/README.zh.md)。

## 引言

以 skill（技能）为代表的自由格式说明往往把原则描述得过于高层和抽象，读者无法据此判断具体变更该怎么做。本准则采用 C++ Core Guidelines 的格式，让每条原则成为可操作的规则：[G.1](general.zh.md#g1) 要求每条规则给出原因、反例或示例以及检查方式，并为替代方案和例外定义可选标题。

开始写代码之前，先阅读[通用](general.zh.md)规则以及变更涉及的每个方面对应的分组，并在编写时遵守它们。

完成变更之前，对照本准则的每条规则审查该变更新增或修改的代码。修复每处违规，或在变更中说明该规则为何不适用。变更不必迁移它本来不改动的已有代码，包括门禁已记录的已有违规（[G.3](general.zh.md#g3)）。

按编号引用规则，例如“违反 G.2”。同样需要阅读所修改产物对应的[防御性模式](../defensive-patterns/README.zh.md)。
