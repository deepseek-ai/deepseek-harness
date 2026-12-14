# Agent Note: 拒绝静默的空 catch 子句

Status: implemented
Archived: 2026-12-13

[English](2026-09-21-reject-silent-empty-catch.md) | 中文

## 问题

空 `catch` 会丢弃其 `try` 的所有失败，包括作者未预料到的缺陷。根规则要求此类子句命名错误、说明丢弃该错误为何安全，并将其 `try` 限制为一条语句，使子句只丢弃作者考虑过的失败。没有检查时，新增子句逐渐偏离该规则，而违反规则的现有子句分布在许多互不相关的包和测试所属模块中。

## 决策

[检查器](../../../../scripts/verify-empty-catch.ts)通过 `pnpm run verify-empty-catch` 运行，使用 TypeScript 语法树解析第一方 JavaScript 和 TypeScript，并报告未命名、未说明原因或包裹多语句 `try` 的空子句；空子句指主体中除 `;` 外不含任何语句的子句。单独的 `_` 视为未命名；lint 要求未使用的绑定以 `_` 开头，因此 `_alreadyGone` 这类符合要求的名称可以说明预期的失败。主体含有其他语句的子句不属于此规则的范围，因为语法无法表明它是否处理了错误。检查器确认形式；审查依据 [dsh-error-handling](../../../skills/dsh-error-handling/SKILL.md#empty-catch-clauses) 中的指引确认名称和原因属实。

检查器复用[清单模块](../../../../scripts/baseline-inventory.ts)的源码发现规则，在整个扫描范围内执行零静默空 catch 子句约束，不维护基线文件或豁免列表。

检查器在[门禁运行器](../../../../scripts/run-gates.ts)的 `hygiene` 和 `check-all` 配置以及 CI 静态模式和主模式中运行。`.catch(() => {})` 等空的 Promise 拒绝处理函数不属于此规则，另由 issue #8033 跟踪。

## 考虑过的替代方案

**在文本中搜索 `catch {}`。** 不采用，因为注释、字符串、空白和绑定模式都会使文本模式失效，而且规则的条件依赖语法树。

## 影响

第一方源码中的每个空 `catch` 子句都必须命名错误、说明丢弃该错误为何安全，并将 `try` 限制为一条语句；任何不符合要求的子句都会让门禁失败。

通过检查器说明每个空子句都符合规定形式。它不证明原因属实，不证明非空处理代码处理了其错误，也不证明包含一个代码块或复合语句的 `try` 只丢弃一个操作的失败。
