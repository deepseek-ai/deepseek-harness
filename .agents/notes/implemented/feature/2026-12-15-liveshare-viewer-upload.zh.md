# Agent Note: LiveShare 查看页的图片与文件上传

Status: implemented

[English](2026-12-15-liveshare-viewer-upload.md) | 中文

## Problem

输入框在图片和文件加入时就立即上传。PR #6831 让每次上传经过所有者的原始 `POST /api/session/uploadFileBinary` HTTP 路由，而该路由是一条精确的 Connection Fetch 路由，只有 owner Peer 能到达。LiveShare 查看页经 Relay 读通道到达所有者，因此尽管 share-viewer 策略允许 `fileUploads/upload` Remote、文档也承诺每条可见会话都接收附件上传，输入框的上传仍到不了会话。单次查看页 RPC 也装不下一整张输入图片：Relay 把每个转发请求体限制在 4 MiB。

## Decision

查看页载体安装 `__DSH_FILE_UPLOAD__`，为既有上传路由提供 fetch 载体。它通过 `liveshareViewer/uploadOpen` 打开一次输入框上传，通过 `liveshareViewer/uploadChunk` 按连续字节偏移发送有序 base64 分块，通过 `liveshareViewer/uploadComplete` 完成，并通过 `liveshareViewer/uploadAbort` 丢弃；默认每块至多 1 MiB 原始字节，使 JSON 请求保持在 Relay 上限以内，upload id 由所有者 `uploadOpen` 的响应生成。

所有者的查看读取处理器像处理 `liveshareViewer/image` 一样自行应答这些调用，不经过 Gateway：它只为分享向该读者提供服务的会话（共享源会话与该读者自己的分叉）打开上传，返回服务端生成的上传 id，接受按连续字节偏移发送的有序 base64 分块，通过完成调用取得存下的值，并在取消时丢弃上传。打开调用检查可见性、声明的 media type 与名称；每个分块检查字节偏移和 base64 编码，组装出的流交给原始路由调用的同一组 `fileUploads.uploadStream` 与 `fileUploads.uploadImageStream` 方法。存下的值和上传服务的拒绝 code 与原始路由返回的一致。原始上传路由仍仅 owner 可用，也没有新增 Typert Remote 或端点分类。一名读者在同一分享下最多持有 8 个未完成上传；上传会在取消、空闲 5 分钟、读者被拒绝或分享关闭时释放。相关源码是 [viewer-upload.ts](../../../../packages/experimental/liveshare/src/host/viewer-upload.ts) 与 [viewer-carrier.ts](../../../../packages/experimental/liveshare-protocol/src/viewer-carrier.ts)。

## Alternatives considered

**把原始上传路由开放给查看者 Peer。** 该路由在构造上绕过 Gateway 访问检查；让非所有者 Peer 进入需要为每条精确 Fetch 路由另建权限路径，并且会在没有查看读取处理器的会话可见性检查的情况下暴露文件与图片上传。

**为编码后的图片上传新增 Typert Remote。** 单个 JSON 请求仍要经 Relay 读通道携带 base64，其 4 MiB 请求体上限会拒绝大多数截图和全部大图；该 Remote 还会重复既有上传服务路径，并需要新的端点分类项。

**提高 Relay 请求体上限。** Relay 在独立部署中运行，并且不解读 DSH 载荷；大的 JSON 请求体还会在每一跳被完整缓冲。

## Consequences

查看者现在可以给分享服务的每条会话暂存输入图片与文件，不受档位和分叉开关影响；输入框复用普通的上传流程、上传错误与回执引用。每次上传约每 MiB 花费一次 Relay 往返，而不是原始路由的单次流式请求，且查看页不报告字节进度，因为自定义上传载体没有进度通道。大文件上传依赖每块保持在 Relay 上限内；默认分块大小给信封留有余量。
