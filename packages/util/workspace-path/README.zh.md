---
description: "浏览器安全的 Workspace 路径辅助函数：拼接相对路径、缩写 POSIX 主目录并生成显示标题。"
kind: "package-library"
---

# dsh-util-workspace-path

[English](README.md) | 中文

## 概述

供 Workspace 相关客户端和控制器包共享、可在浏览器使用的路径辅助函数。该包负责拼接 Workspace 相对路径、缩写用于展示的 POSIX 主目录、从 POSIX 或 Windows 路径提取 Workspace 标题、把路径拆成目录部分与末段供展示，并拥有在 Sidebar 与资源模型之间命名工作区文件的 `dsh-resource://file/…` 地址语法。该包还按根目录读取路径：`relativizeToCwd` 在显示时省略前缀，`relativePathUnder` 返回绝对路径在某个根目录之下书写的部分，`relativeDirectoryUnder` 按目录树的键命名绝对目录，统一分隔符并去掉 `.` 段。它不提供 Cordis service，也不持有运行时状态。

## 目录

- [文件地址](#file-addresses)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="file-addresses"></a>
## 文件地址

`resolveWorkingDirectory(projected, fallback)` 在投影值为字符串时返回该值，否则返回备用目录。`listedWorkingDirectory(list, id)` 按 ID 从 Session 的列表行读取本地目录：先采用该行的 `workingDirectory` 投影，否则采用原始 `cwd`。没有对应的列表行或目录未知时返回 `undefined`。

资源地址 = `dsh-resource://<type>/…`，type（URI 的 host）即资源协议键（`file`，或插件在 `ResourceProtocolMap` 中声明的键）；其他 scheme 属导航协议，另行定义。`dsh-resource://file/session/<sessionId>/<path>`（非本机执行主机可选附加 `?host=<hostId>`）指定授权 Host 读取的 Session、可选执行主机以及工作区相对或绝对路径。前导斜杠保留在路径中：`/etc/hosts` 对应 `dsh-resource://file/session/s//etc/hosts`，远程文件对应 `dsh-resource://file/session/s//srv/app.ts?host=dev-01`，Windows 盘符对应 `dsh-resource://file/session/s/C:/x/y.txt`，UNC 对应 `dsh-resource://file/session/s///server/share/y.txt`。Host 解析路径并执行访问检查。`absolute/<path>` 形式仍可解析，但不携带授权 Session，因此 file 提供方不能读取，Preview 也不认领；两者均不借用当前或 Tab Session。语法住在 [`src/file-address.ts`](src/file-address.ts)；路径辅助函数留在 [`src/index.ts`](src/index.ts) 并再导出它。

`sessionFileAddress(sessionId, path, hostId?)` 将 `\` 归一为 `/`，去掉前导 `./`，但保留前导 `/` 字符；传入 `hostId` 时附加 `?host=<encodedHostId>`。id 和每个路径段都做组件编码，`:` 保持字面。`fileAddressFor(sessionId, cwd, path, hostId?)` 始终构造 Session 地址，并在能得到绝对路径时把它写进地址，因此 Session 的目录移动后该地址仍指向同一个文件：绝对路径原样保留，相对路径与 `cwd` 拼接。只有 `cwd` 未知时相对路径才保持相对。`absoluteFileAddress(absolutePath)` 只构造不带 Session 的形式。`parseFileAddress(address)` 检查精确的文件地址前缀、在存在 `host` 查询参数时解码它（忽略其他查询参数与片段）、逐段解码，并为 Session 地址返回 `{ scope, sessionId, path, hostId? }`，为不带 Session 的形式返回 `{ scope, path }`。其他 type 或 scheme、未知作用域、缺 id 或路径，或错误转义都返回 `undefined`。

`fileMediaUrl(base, path, target?)` 从已解码的绝对路径与可选 `{ sessionId, hostId? }` 目标生成带认证文件路由的 URL，目标带 `hostId` 时附加 `sessionId=...&host=...`，支持 HTTP(S) 应用基址与桌面端 `dsh-app://app/` 来源，保留字面量百分号与部署前缀，并拒绝其他应用基址、相对路径、网络路径前缀和控制字符。Markdown 调用方先解码所写 URL；原生文件卡片路径原样传入。

-----

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **路径解析仅处理字面值**——它识别 POSIX 绝对路径、Windows 盘符路径和 UNC 路径，拼接相对路径时保留 Workspace 路径的分隔符，但不访问文件系统，也不规范化 `.` 与 `..` 路径段。
- **主目录缩写仅支持 POSIX**——Windows 路径保持不变，因为可移植浏览器无法安全推断 Windows 主目录路径等价关系。


<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
