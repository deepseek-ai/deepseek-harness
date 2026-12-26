---
kind: upgrade-guide
description: "插件改为在 @deepseek-ai/dsh-llm/types 上声明消息来源和其他 LLM 映射表条目，不再使用包的根入口。"
---

# 在 `@deepseek-ai/dsh-llm/types` 上声明 LLM 映射表条目

[English](guide.md) | 中文

## 变更

DSH 各包现在把 `MessageSourceMap` 条目合并到 `@deepseek-ai/dsh-llm/types`。此前使用的 `declare module '@deepseek-ai/dsh-llm'` 还会把仅属于 Host 的 `ctx.llm` 和 `ctx.attachments` 声明带入浏览器代码。

仍向包根入口合并声明的 TypeScript 插件会受影响。同一次编译中同时存在针对两个模块名的声明时，TypeScript 可能丢弃其中一组，且不报告合并失败。被丢弃的来源随后会报出 `Type '"my-plugin"' is not assignable to type 'MessageSource'` 之类的错误；是否出现取决于文件加载顺序。

此变更只影响类型检查。消息内容、会话日志和该包的运行时导出均不变，因此已编译的插件无需重新构建即可继续运行。

## 迁移

1. 在插件的所有 `.ts` 和 `.tsx` 文件（包括测试）中查找 `declare module '@deepseek-ai/dsh-llm'`。其中可能出现的接口有 `MessageSourceMap`、`ContentBlockMap`、`FinishReasonMap` 和 `ModelModalityMap`。
2. 在模块名后追加 `/types`，接口内容保持不变：

   ```ts
   import type {} from '@deepseek-ai/dsh-llm/types'

   declare module '@deepseek-ai/dsh-llm/types' {
     interface MessageSourceMap {
       'my-plugin': { kind: 'my-plugin' }
     }
   }
   ```

3. 在同一次修改中更新所有声明，不要同时保留两个模块名。Host 代码从 `@deepseek-ai/dsh-llm` 导入 `createUserMessage` 等函数的写法无需修改。
4. 使用新的 DSH 包对插件执行类型检查。确认 `createUserMessage` 接受 `source: { kind: 'my-plugin' }`，并拒绝未声明的来源。
