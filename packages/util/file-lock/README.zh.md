---
description: "供 Host 包使用的按锁路径跨进程互斥：获取时不等待，持有者放弃或其进程结束时由内核释放。Session 持久化后端通过它持有写锁。"
kind: "package-library"
---

# @deepseek-ai/dsh-file-lock

[English](README.md) | 中文

## 概述

`dsh-file-lock` 为 Host 包提供一把不会比持有者活得更久的锁。`FileLock.tryAcquire` 不等待地获取某个路径的锁，其他持有者占用时返回 `undefined`。持有者释放锁或其进程结束时，内核会放弃这把锁，因此调用方从不需要让锁过期或接管锁。POSIX 用 `flock(2)` 锁住文件；Windows 持有由路径派生的命名信号量。需要排队等待的短暂读-修改-写入循环，请改用 `dsh-atomic-write` 的 `withFileLock`。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时使用

当一个进程在工作期间必须独占某个目录或文件，而另一个进程必须能立即判断该持有者是否仍在运行时，使用 `FileLock`。JSONL 与 SQLite 两个 Session 持久化后端在写句柄的整个生命期内为每个 Session 持有一把锁，因此第二个进程无法写入同一个 Session，崩溃的写入方也不会阻塞任何人。

### 获取锁

```ts
import { FileLock } from '@deepseek-ai/dsh-file-lock'

declare const work: () => Promise<void>

const lock = await FileLock.tryAcquire('/home/u/.dsh/sessions/work/s1/session.lock')
if (lock !== undefined) {
  try {
    await work()
  } finally {
    await lock.release()
  }
}
```

`tryAcquire` 的结果是已持有的锁；其他持有者占用该路径时，结果是 `undefined`。对同一路径的两次获取在进程之间和同一进程内都互斥。锁路径所在的目录必须存在。POSIX 在锁文件不存在时创建一个空文件，释放时保留它；Windows 不创建文件。`release` 可以调用多次。

### 在本锁与 `withFileLock` 之间选择

[`dsh-atomic-write`](../atomic-write/README.zh.md) 导出的 `withFileLock` 是另一种锁，用途不同。

| | `FileLock` | `withFileLock` |
|---|---|---|
| 持有时长 | 调用方持有多久就多久，最长到进程结束 | 一次操作 |
| 其他持有者占用时 | 立即返回 `undefined` | 等待，超时后以 `FILE_LOCK_TIMEOUT` 失败 |
| 持有者进程结束后 | 立即可用，因为内核已释放 | 下一个写入方探测所记录的 PID 后删除锁文件 |
| 磁盘上 | POSIX：一个从不删除的空锁文件。Windows：没有 | 记录持有者 PID 的 `<filename>.lock`，释放时删除 |

### 需要考虑的失败

在 POSIX 上，锁文件无法打开、加锁或回读时，`tryAcquire` 以 Node 系统错误拒绝；目录不存在时以 `ENOENT` 拒绝。Windows 上 Win32 调用失败时，以同样形式的错误拒绝，其 `win32Code` 为 Win32 错误码。POSIX 主机需要对应平台的预编译 [`node-addon-system`](../../../native/system/README.zh.md) addon；缺少它时 `tryAcquire` 拒绝。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现内部细节——点击展开</summary>

锁是由一个已打开的描述符或句柄拥有的内核对象。通过 `release` 或进程结束把它关闭，是放弃锁的唯一方式。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `FileLock`：POSIX 获取流程与平台选择 |
| [`src/win32.ts`](src/win32.ts) | Windows 信号量调用，首次使用时通过 Koffi 绑定 |

### POSIX 获取

`tryAcquire` 打开锁文件，并通过 `@deepseek-ai/node-addon-system/flock` 在描述符上获取非阻塞的独占 `flock(2)`。`EAGAIN` 与 `EWOULDBLOCK` 表示另一个描述符持有该锁。`flock` 锁属于被打开的文件，而不属于它的路径，因此如果文件在打开和加锁之间被删除或替换，调用方持有的就是一把别人看不到的锁。所以获取流程会比较已加锁描述符与路径上当前文件的设备号和 inode，不一致时重新开始。它最多进行三轮，每一轮路径都发生变化时报告为已被持有。

释放时关闭描述符并保留文件。删除它会让后来的获取方锁住一个新文件，而被删除文件的持有者仍在运行。

### Windows 获取

`tryAcquire` 创建计数为 1 的信号量 `Local\dsh-session-lock-<小写绝对路径的 sha256>`，并以零超时等待它。等待超时表示另一个句柄持有它。该对象在文件系统中不存在，因此持有锁期间可以读取、搜索和删除锁所在的目录；最后一个句柄关闭时对象被销毁。释放时恢复计数并关闭句柄。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

阅读以下页面，了解这把锁的使用方和它所依赖的部分。

- [JSONL Session 持久化](../../session/session-persistence-jsonl/README.zh.md)——写句柄打开期间为每个 Session 持有一把锁。
- [SQLite Session 持久化](../../session/session-persistence-sqlite/README.zh.md)——为其 Session 产物和旧数据导入持有同一把锁。
- [原生系统 addon](../../../native/system/README.zh.md)——提供异步的 `flock(2)` 调用。
- [原子文件写入](../atomic-write/README.zh.md)——`withFileLock`，用于一次读-修改-写入循环的等待式锁。
- [util 分组地图](../README.zh.md)——本包所属的工具包家族。

-----

<a id="model-experience"></a>
## 模型体验

无，因为这是一个跨进程加锁原语，不注册任何面向模型的内容。

#### KV Cache 影响

这里没有任何内容进入请求前缀，因此不影响提供方缓存复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了本包不适用的场合。它们是当前的包约束，不是任务待办。

- **没有等待式获取**——`tryAcquire` 立即报告锁已被持有。需要等待的调用方按自己的节奏重试。
- **卡住的持有者一直持有锁**——没有任何机制让锁过期或被接管，因此持有锁时挂起的进程会阻塞其他获取方，直到它退出。在 POSIX 上，删除锁文件可以让下一个获取方使用该路径，而卡住的持有者仍持有被删除文件上的锁。
- **单台主机**——Windows 信号量只存在于一台机器上；共享网络文件系统的多台主机之间的 POSIX 互斥取决于该文件系统对 `flock(2)` 的支持，NFSv3 不能可靠提供。
- **单个 Windows 登录会话**——信号量名称位于 `Local\` 命名空间，因此同一台机器上不同登录会话的进程不会互斥。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

Windows 信号量名称保留前缀 `dsh-session-lock`。已发布的 Session 持久化版本用这个名称持有写锁，使用其他名称的版本无法与它们互斥。

</details>
