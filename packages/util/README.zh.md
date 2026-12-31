---
description: "共享工具家族的包映射：原子文件写入、文件锁、品牌化 id、双端队列、JSON 值、harness 主目录路径、启动环境、原生命令、Bubblewrap 沙箱参数、共享的文件操作规则、打包 ripgrep、输出保留、内存搜索过滤、时间与时区词汇、超时，以及官方包列表。"
kind: "package-group"
---

# util/：共享工具

[English](README.md) | 中文

## 概述

`util/` 组为能力包提供共享的机制原语，避免重复实现。它涵盖原子写入、品牌化 id、双端队列、无损 JSON 值、UUID、Harness home 路径、启动环境、出站代理策略、原生命令、Bubblewrap 参数、文件操作规则、打包 ripgrep 的执行、输出保留、内存搜索过滤、时区、时刻与时间段词汇，以及超时处理。这里的每个根入口都是库：它不注册产品服务或事件，业务语义仍由消费它的能力负责。例外是 `official-bundles`：它不是机制原语，而是以纯数据形式保存安装方和插件管理器的官方包列表，由各自的消费方应用。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

每个包提供一个原语或一组数据；打开对应包页面了解如何使用。

| 包 | 职责 |
|---|---|
| [`brand/`](brand/README.zh.md) | 提供名义字符串类型及其无状态构造函数 |
| [`error/`](error/README.zh.md) | 无依赖、带稳定可路由 code 的 `HarnessError` 基类 |
| [`package-manifest/`](package-manifest/README.zh.md) | 包 manifest（元数据清单）的共享 TypeScript 声明 |
| [`plugin-detail/`](plugin-detail/README.zh.md) | 选择插件详细介绍文档，并从本地包和 npm 文件 CDN 读取它们 |
| [`plugin-market-index/`](plugin-market-index/README.zh.md) | 校验插件市场索引格式 1，并生成锁定版本的安装参数 |
| [`official-bundles/`](official-bundles/README.zh.md) | 列出安装随附、提供、按需安装或已退役的官方组合包和插件包，以及插件管理器保护或展示的包 |
| [`crypto/`](crypto/README.zh.md) | 基于跨运行时 `crypto.getRandomValues` 原语生成 RFC 9562 v4 UUID |
| [`deque/`](deque/README.zh.md) | 提供摊销常数时间的队列操作和有界空闲存储 |
| [`chunked-list/`](chunked-list/README.zh.md) | 通过有界追加复制和检查点校验保留不可变列表版本 |
| [`values/`](values/README.zh.md) | 校验、创建快照、比较和冻结无损 JSON 兼容值 |
| [`home-paths/`](home-paths/README.zh.md) | 解析统一的 Harness 主目录并拼接共享的用户数据路径 |
| [`http-proxy/`](http-proxy/README.zh.md) | 解析出唯一的出站代理策略，并为 `fetch`、SDK agent（智能体）与 spawn 的子进程安装它 |
| [`launch-environment/`](launch-environment/README.zh.md) | 冻结的启动环境，记住每个值来自哪一层 |
| [`atomic-write/`](atomic-write/README.zh.md) | 原子文件替换与跨进程写锁 |
| [`file-lock/`](file-lock/README.zh.md) | 按路径的跨进程锁，持有者退出时由内核释放 |
| [`lazy-require/`](lazy-require/README.zh.md) | 在首次使用时按调用方位置加载兼容 CommonJS 的 Host 依赖 |
| [`native-command/`](native-command/README.zh.md) | 直接运行宿主原生命令，绝不拼 shell 字符串 |
| [`bwrap/`](bwrap/README.zh.md) | 构建 Bubblewrap 参数与诊断，把 Linux 命令的文件写入限制在沙箱策略之内 |
| [`file-operations/`](file-operations/README.zh.md) | 通过一个作用于某台机器 `node:fs` 的自包含函数，执行 `FileSystem` 的文件规则——版本守卫、暂存发布、换行风格与文本检查 |
| [`file-drag/`](file-drag/README.zh.md) | Web 与 Desktop 共用的导出文件名辅助函数及原生文件拖放传递请求 |
| [`ripgrep/`](ripgrep/README.zh.md) | 解析打包的 ripgrep 二进制，通过调用方的子进程服务启动它，并流式读取输出记录 |
| [`workspace-path/`](workspace-path/README.zh.md) | 提供浏览器安全的 Workspace 路径与显示辅助函数 |
| [`text-search/`](text-search/README.zh.md) | 过滤内存搜索列表并排序：名称按模糊匹配，较长文本按子串匹配，覆盖值所带的每种语言 |
| [`code-language/`](code-language/README.zh.md) | 把文件名后缀映射为 Code 预览、diff 审阅与 read 卡片所渲染的语法高亮语言 |
| [`text-detection/`](text-detection/README.zh.md) | 按 Git 的规则判断文件内容是文本还是二进制，并把文本按严格 UTF-8 解码 |
| [`text-secrets/`](text-secrets/README.zh.md) | 按公开格式识别文本中的凭据 |
| [`output-retention/`](output-retention/README.zh.md) | 限制面向模型的输出并报告精确的省略元数据 |
| [`time/`](time/README.zh.md) | 解析严格的时刻、本地日历与调用方所报的 IANA 时区，并持有毫秒精度的时间段 |
| [`timeout/`](timeout/README.zh.md) | 截止时间运算、信号融合与超时和取消分类 |

-----

<a id="related-documentation"></a>
## 相关文档

- [根包映射](../README.zh.md)——`util/` 在所有包组中的位置。
- [生成配置目录](../../docs/config-catalog.zh.md)——本组所属的库包索引。
- [添加包实操手册](../../docs/cookbook/adding-a-package.zh.md)——新的共享原语如何落入本组。

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
