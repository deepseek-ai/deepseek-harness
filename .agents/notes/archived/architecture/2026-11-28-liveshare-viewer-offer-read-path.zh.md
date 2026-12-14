# Agent Note: LiveShare viewer offer read path

Status: implemented
Archived: 2026-12-13

[English](2026-11-28-liveshare-viewer-offer-read-path.md) | 中文

## 问题

`share-viewer` 策略在以下场合都会计算一次 bindings：读者的每次调用；`session/list`、`session/search`、`workspace/follow` 与 `session/control` 基线中 `allows()` 过滤的每一行 Session；Gateway 转发给读者的每条 Session 通知。每次计算都要读取[插件方法目录](../feature/2026-11-02-liveshare-plugin-method-catalog.zh.md)，把平台提供的方法与该 share 的选择求交集，而目录每次都从 Typert registry 重新构建。

重建时还会读取展示用的元数据。对于没有 bundle 标题覆盖的包注册的每个方法，它都会解析该包，并同步读取 `package.json` 和最多八个 `locale/*.json` 文件，而且是按方法而不是按包读取。因此读者对 S 个属主 Session 的列表就要在 Node 主线程上重建 S 次。在本地磁盘上，一个读者打开页面就会让属主阻塞数秒；网络文件系统还会把每次读取乘上一次往返。而判断本身从不使用这些数据：它只读插件键和端点名，包名和标题只服务于属主的分享对话框。

实际运行中 bundle 标题是空的。主机只在挂载时读取一次插件管理器，并且要求它当时已经处于活动状态，所以在插件管理器稍后才启动的主机上，每个组件都按命名空间分组，核心 profile bundle 的组件也无法被识别。

## 决定

[`shareable-catalog.ts`](../../../../packages/experimental/liveshare/src/host/shareable-catalog.ts) 中目录的两个读取方都通过同一个 `PluginGroupingReader` 对 registry 分组，它依据插件管理器报告的 bundle 列表作答：

- `shareableEndpointOffer` 只返回插件键和端点名。`share-viewer` 策略和属主的 `setCapabilities` 校验都通过 share host 的 `offeredEndpoints` 读取它，因此被接受的选择恰好就是判断能够开放的范围。
- `shareableViewerCatalog` 为 `liveshareShares/capabilities` 返回同样的行，并附上包名、本地化标题和方法说明。它单独的元数据读取函数在每次调用中对每个行所属的包最多执行一次；没有 bundle 标题覆盖的组件在属主打开对话框时读取它自己的标题文件。

`EndpointOfferCache` 把 offer 与构建它时的 registry 快照和分组读取函数一起保存。只要一次注册仍然存在，registry 返回的就是同一批描述符对象，所以逐个比较当前快照即可在一遍遍历内发现注册、撤回或重新注册；换了分组读取函数则重新分组。

share host 通过 `ctx.inject(['pluginManager'])` 读取 bundle 列表，每当有插件管理器可用时都会读取。在插件管理器报告之前，offer 和目录都为空：在无法区分核心组件时不开放任何插件方法。插件管理器已经离开后才返回的列表不生效；列表读取失败时 offer 保持为空并写日志。报告到达、registry 变化或撤回都会调用 `remoteAccess.invalidate()`，使已打开的读者快照与下一次判断一致。

只有当 share 的全局开关不是 `none` 时，策略才会读取 offer。

## 备选方案

**把现有目录连同标题一起做记忆化。** 这能去掉重复读取，但判断结果仍与它用不到的展示元数据绑定，而且每次变化后的第一次构建仍会在判断路径上读盘。

**通过 registry 的 `subscribe()` 失效缓存。** 缓存会依赖一个它无法核实的通知；比较快照每次判断只需遍历一遍描述符，而且不会漏掉变化。主机仍然订阅，但只用于让已打开的读者快照重新计算。

**在 bundle 列表到达前按命名空间开放。** 这正是曾把核心组件开放出去的行为；在插件管理器作答前的短暂时间内返回空 offer，不会让读者失去任何本应得到的权限。

**把开放的端点存进 share 记录。** 这样可以完全去掉读取，但会冻结一个本应跟随已安装插件变化的 offer：插件不再注册的端点仍会被授予。

**让 `remote-access` 策略变成异步。** 策略因而可以等待缓存刷新，但这会为了一个调用方而放宽所有非属主主体都使用的公共接口，还会把延迟挪进判断本身。

## 影响

无论组合中安装了什么，读者判断都不会发起任何文件系统调用。它在 offer 上的开销是取一次 registry 快照并遍历一遍；只有在 registry 或 bundle 列表变化后才会重新分组和排序。缓存只保留一个快照数组和由它构建的 offer 行。

没有插件管理器，或插件管理器无法列出 bundle 的主机，不向分享读者开放任何插件方法。存储的选择若点名某个命名空间行，而该行现在被报告的 bundle 分组，那么在属主重新保存之前它不开放任何方法。

## 测试

[`host-viewer-capabilities.spec.ts`](../../../../packages/experimental/liveshare/tests/host-viewer-capabilities.spec.ts) 在真实的 Typert registry 和 remote-access 服务上挂载 share host。它在 share 开放全部方法之后注册一个没有 bundle 标题覆盖的包的方法，使判断重建 offer，并观察到 `existsSync`、`readFileSync` 和 `statSync` 从未被调用。它跟随读者自己的访问快照，观察到方法注册、撤回，以及晚于主机启动的插件管理器报告 bundle 时快照都会重新计算；核心组件始终不进入 offer。其它用例覆盖替换插件管理器、插件管理器离开后才返回的列表，以及列表读取失败。[`shareable-catalog.spec.ts`](../../../../packages/experimental/liveshare/tests/shareable-catalog.spec.ts) 覆盖 offer 与目录的一致性、每个包只读一次元数据，以及缓存的复用与失效；[`viewer-access-policy.spec.ts`](../../../../packages/experimental/liveshare/tests/viewer-access-policy.spec.ts) 覆盖不开放任何插件方法的 share 不读取 offer。
