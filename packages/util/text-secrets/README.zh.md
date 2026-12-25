---
description: "按公开格式识别文本中的凭据；可在浏览器和 Node 中使用。"
kind: "package-library"
---

# dsh-util-text-secrets

[English](README.md) | 中文

## 概述

当 Host 或 Client 包需要找出文本中的凭据时，使用 `dsh-util-text-secrets`。`CredentialScanner` 按公开格式找出服务商的密钥和令牌、JSON Web Token、私钥块和地址密码，并把每一处报告为一个范围，连同它所属的格式。本包只使用 JavaScript 内置对象，不注册任何内容，扫描状态只保存在调用方创建的 `CredentialScanner` 里。

## 目录

- [使用本包](#use-this-package)
- [可识别的格式](#recognized-formats)
- [了解实现](#understand-the-implementation)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

[`dsh-client-ui-secret-mask`](../../client/ui-secret-mask/README.zh.md) 的每个匹配器持有一个 `CredentialScanner`，并把它报告的每个范围遮挡显示。

```ts
import { CredentialScanner } from '@deepseek-ai/dsh-util-text-secrets'

declare const text: string

const scanner = new CredentialScanner()
for (let from = 0; scanner.find(text, from); from = scanner.end) {
  console.log(scanner.kind, scanner.privateKey, text.slice(scanner.start, scanner.end))
}
```

`find(text, from)` 返回 `from` 处或之后是否有凭据开始，并把最近的一个记录在 `start`、`end`、`kind` 和 `privateKey` 中；没有找到时这些字段保持原值。扫描器会记住对最近一段文本的测量结果，所以一个实例向前扫描一段文本的总耗时是线性的；一个实例同一时间只服务一个调用方。

-----

<a id="recognized-formats"></a>
## 可识别的格式

`CredentialScanner` 只为符合下列格式之一的值报告范围。`kind` 是范围内最早候选的格式。

| `kind` | 值 | 示例 | 报告的范围 |
| --- | --- | --- | --- |
| `prefixed-key` | 模型服务和 Google API 密钥 | 至少含一个数字的 `sk-…`、`AIza…` | 整个密钥 |
| `prefixed-key` | 代码托管和包注册表令牌 | `ghp_…`、`github_pat_…`、`glpat-…`、`npm_…`、`hf_…` | 整个令牌 |
| `prefixed-key` | 云访问密钥 ID | `AKIA…`、`ASIA…`、`LTAI…`、`AKID…` | 整个 ID |
| `prefixed-key` | 协作和支付令牌 | `xoxb-…`、`sk_live_…`、`rk_test_…`、`whsec_…` | 整个令牌 |
| `prefixed-key` | JSON Web Token | `eyJ….eyJ….…` | 全部三段 |
| `private-key` | 私钥块 | `-----BEGIN … PRIVATE KEY-----` | 到第一个 `END` 行为止，没有则到文本末尾 |
| `address-password` | 地址密码 | `postgres://user:password@host/db` | 只有密码，包括用作密码的令牌 |

互相重叠的候选并入最早的一个，所以不会只报告凭据的一部分。每个 `private-key` 范围的 `privateKey` 都为 true，有私钥块并入的其他范围也是。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现内部细节——点击展开</summary>

格式以数据的形式写在 [`src/credential-formats.ts`](src/credential-formats.ts) 中：每种格式开头的字面量，以及其后那一串字符如何校验。[`src/format-tables.ts`](src/format-tables.ts) 在首次使用时由这份列表生成查找表。扫描器不分配内存。一个只含字面量的多选模式找出格式可能开始的位置；当一个字面量的后缀可以是另一个字面量的开头时，扫描从该后缀处继续。格式校验是有界的字符比较和 sticky 的 `[class]*` 模式，后者在第一个不属于该字符类的字符处停下，不留回溯的余地。每段文本的连续字符结束位置、下一个数字和下一个私钥 `END` 行会跨查询记忆。起点相同时，私钥、地址密码和前缀格式依次优先。当地址的 `://` 在查询偏移之前时，只有偏移之后依次是 `:`、密码和 `@`，扫描器才回头越过用户名，所以从地址内部任何位置查询都会找到同一个密码。[`tests/regex-oracle.ts`](tests/regex-oracle.ts) 用正则表达式写出这些格式，等价性测试在生成的文本上从每个查询偏移比较两者。

</details>

-----

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **识别需要公开格式**——不符合任何一种[可识别格式](#recognized-formats)的凭据不会被报告：`password=…`、`API_KEY=…` 这类带名字的赋值、写在句子里的密码和验证码都没有公开格式。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
