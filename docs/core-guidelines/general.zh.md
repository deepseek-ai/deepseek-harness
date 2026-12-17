# G：通用

[English](general.md) | 中文

适用于本仓库全部代码以及本准则本身的规则。

<a id="g1"></a>
## G.1：每条规则都按标准格式编写

### 原因

固定格式让每条规则的要求、理由和适用范围都出现在同一位置。稳定编号让审查无需引述原文即可引用规则。

### 反例

```md
## Callbacks

Callbacks caused bugs before, so prefer other designs where possible.
```

没有编号，标题不是祈使句。要求埋在理由里，也没有说明如何发现违规。

### 示例

```md
<a id="g9"></a>
## G.9: <One imperative sentence>

### Reason
### Example, bad
### Example
### Enforcement
```

### 注解

一个规则分组是本目录中除 `README.md` 外、以分组命名的一对双语文件，例如 `general.md` 和 `general.zh.md`。其一级标题为 `<字母>：<名称>`，后接一段说明该分组范围的文字。`<字母>` 由一个或多个大写字母组成，在各分组之间唯一。[README.zh.md](README.zh.md) 列出全部分组和规则；新增规则时在同一变更中把它加入其中。

一条规则是所属分组文件中的一个二级标题 `<字母>.<n>：<标题>`。标题前放一个 `<a id>` 锚点，取值为去掉点号的小写编号。`<n>` 按添加顺序从 1 开始计数。删除的规则编号不再复用。

标题是一句陈述要求的祈使句。

正文是按以下顺序排列的三级标题。`原因` 和 `检查方式` 必需。`反例` 与 `示例` 至少给出一个。其他标题没有内容时省略。括号中是英文版的标题。

- `原因`（`Reason`）：规则防止的缺陷或代价。
- `反例`（`Example, bad`）：一处违规。
- `示例`（`Example`）：同一场景下合规的代码。
- `替代方案`（`Alternative`）：被禁止的写法应替换成什么。
- `例外`（`Exception`）：规则不覆盖的情形。
- `注解`（`Note`）：定义与细节。
- `检查方式`（`Enforcement`）：拒绝违规的检查，或审查者需要标记的情形。

句子简短直接。

### 检查方式

审查：标记偏离此格式的规则。`verify-translation-pairing` 拒绝两种语言版本结构不一致的分组文件。

<a id="g2"></a>
## G.2：避免在公共接口参数中使用回调

### 原因

- 难以阅读和推理。回调参数的类型没有说明被调用方何时调用它、调用几次，以及它抛异常时会怎样。
- 无法序列化。函数无法跨越进程边界，因此这样的接口不能作为 `@Remote` 方法或 SDK 方法。

### 反例

```ts
export interface UploadProgress { readonly loaded: number; readonly total?: number }

/** Upload `data`; `onProgress` runs for each chunk. */
export declare function upload(
  data: Uint8Array,
  onProgress?: (progress: UploadProgress) => void,
): Promise<string>
```

`onProgress` 会不会在 promise 落定后运行？它抛异常时会怎样？签名没有说明。

### 示例

```ts
export type UploadEvent =
  | { readonly type: 'progress'; readonly loaded: number; readonly total?: number }
  | { readonly type: 'done'; readonly fileId: string }

/**
 * Upload `data`. Yields one `progress` per chunk, then one `done`.
 * A failure rejects the next read; leaving the loop cancels the upload.
 */
export declare function upload(data: Uint8Array): AsyncIterable<UploadEvent>
```

顺序、失败和取消都遵循迭代协议。调用方的异常留在调用方自己的循环里。

### 替代方案

- 单个结果：返回 `Promise`。
- 中间结果，例如后续步骤之前创建的子项 id：把操作拆成由调用方按顺序发起的多次调用。
- 一系列值：返回 `AsyncIterable`。
- 面向任意数量监听器的通知：发出类型化 Cordis 事件，由消费方通过 `ctx.on()` 订阅。
- 可替换的策略或工厂：声明一个由提供方实现的 Cordis 服务。

### 例外

- 事件处理函数：调用方为接收事件而注册的函数或对象，例如 `ctx.on()` 的监听器（注册返回其 disposer），以及客户端组件的事件 prop，例如 `onClick`。传给处理函数的 waterfall `next()` 属于处理函数签名的一部分。
- 被调用方在调用返回或其 promise 落定之前就已调用完毕、异常会传回调用方、且不会保留的函数，例如比较函数或在锁内运行的任务。

### 注解

公共接口指包入口导出、Cordis 服务方法、`@Remote` 方法或 SDK 方法。

### 检查方式

审查：在新增或修改的公共接口中，标记任何不属于例外的函数类型参数，或选项参数中的函数类型字段。

<a id="g3"></a>
## G.3：新增规则如果能用脚本检查，同时加上门禁

### 原因

审查者会忘记规则，同样的违规就会再次出现。门禁自动拦住增量违规。存量违规记在一份列表里，所以规则立即生效，存量代码可以以后再改。

### 反例

```md
### Enforcement

Review: flag a direct assertion to `unknown`.
```

脚本能找出每一处直接断言为 `unknown` 的代码，这条规则却要靠每个审查者记住。

### 示例

```md
### Enforcement

`verify-no-unknown-casts` rejects a direct assertion to `unknown` that `scripts/no-unknown-casts.baseline.json` does not record.
```

### 注解

不需要人工判断就能找出违规的规则，可以用脚本检查，例如某种语法形式、某个导入或某种文本模式。需要判断的规则只靠审查，例如某个回调是否属于 [G.2](#g2) 的例外。

在新增规则的同一变更中：

- 加上门禁。列表没有记录的违规都会让门禁失败。
- 写出存量违规列表。没有命令能生成它。
- 在 `scripts/run-gates.ts` 中注册门禁。
- 在规则的 `检查方式` 中写明门禁名称。

常规检查容忍已失效的列表条目，并附带 `--prune` 命令将其打印出来；按需运行 `--prune` 将其移除。审查会拒绝向列表添加条目的变更，所以列表只减不增。

对 TypeScript 或 JavaScript 语法形式，基于 `scripts/baseline-inventory.ts` 编写门禁。它按文件和语法指纹记录每处违规，`--prune` 会删除不再匹配代码的条目。

### 检查方式

审查：标记能用脚本检查却没有门禁的新增规则。标记向门禁列表添加条目的变更。

<a id="g4"></a>
## G.4：只存储状态，用函数或方法计算派生值

### 原因

- 值会陈旧。只有对来源的每次写入都同时更新存储的派生值，这个值才正确。新增的写入路径、提前返回，或两次写入之间抛出的异常，都会让它出错，而且没有任何地方报告这一差异。
- 不变量分散。存储值与其来源之间的关系必须在对每个来源的每次操作之后都成立，因此每个写入方都必须维护它。函数在一处写明这一关系。
- 出现两个答案。存储值与其来源不一致时，读取方无法判断哪一个正确。

### 反例

```ts
/** Tool calls of one turn. */
export class ToolCalls {
  private readonly finished = new Map<string, boolean>()
  private pendingCount = 0

  start(id: string): void {
    this.finished.set(id, false)
    this.pendingCount++
  }

  finish(id: string): void {
    this.finished.set(id, true)
    this.pendingCount--
  }

  /** Number of started calls that have not finished. */
  pending(): number {
    return this.pendingCount
  }
}
```

`pendingCount` 表示 `finished` 中未完成的调用数。对同一 id 第二次调用 `start` 或 `finish`，或对未知 id 调用 `finish`，都会改变它，而这个数量并没有变。以后每一种作用于 `finished` 的操作，例如取消或恢复，也都必须更新它。

### 示例

```ts
/** Tool calls of one turn. */
export class ToolCalls {
  private readonly finished = new Map<string, boolean>()

  start(id: string): void {
    this.finished.set(id, false)
  }

  finish(id: string): void {
    this.finished.set(id, true)
  }

  /** Number of started calls that have not finished. */
  pending(): number {
    return [...this.finished.values()].filter(done => !done).length
  }
}
```

`finished` 是唯一的存储值。任何调用序列之后，`pending()` 都正确。

### 替代方案

- 由一个对象的字段计算出的值：该对象的方法或 getter。
- 由多个对象或普通数据计算出的值：以它们为参数的自由函数（[C++ Core Guidelines C.4](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rc-member)）。
- React 组件渲染的值：在渲染期间计算，而不是放在 state 或 effect 中。依赖完整的 `useMemo` 属于「例外」一节中的缓存。由父层渲染的值，见 [effect 绝不把渲染期可派生的数据推给父层](../defensive-patterns/client-components.zh.md#effects-never-push-render-derived-data-to-a-parent)。
- 太慢、无法在每次读取时重复执行的计算：满足「例外」一节条件的缓存。

### 例外

- 由此后永不改变的数据源计算一次的值：由另一个常量构造的模块常量，或由 `readonly` 值在构造函数中计算出的 `readonly` 字段。之后的写入无法让它陈旧。
- 在一次渲染期间计算、被那次渲染的输出读取的值：返回的元素及其携带的处理函数所使用的 `const`。下一次渲染会重新计算它。如果之后的渲染让一个回调保持存活而不是新建它，该回调读取的就是创建它的那次渲染的值，缺陷在于保留它。
- 缓存：仅为性能而保留的存储派生值，用于避免重复执行计算、重复读取持久化数据或重复渲染。缓存：
  - 只有一个所有者写入它。输入变化时，由该所有者重新计算或清空它，或对它施加一个更新函数。或者，缓存记录计算它所用的输入版本，由所有者在输入版本不同时重新计算它。
  - 返回重新计算所得的结果，或返回一个标注了它所反映的输入版本的结果，例如投影到达的检查点。不处理该标注的读取方只通过所有者的函数读取缓存。
  - 可以去掉它，代价只是时间。

### 注解

存储值是之后的调用、渲染或事件处理函数会读取的变量或属性：类字段、对象属性、模块变量或闭包变量、React state 或 ref、存储（store）中的条目，或持久化记录。只由写入它的那次调用读取的局部变量不是存储值。

如果一个存储值按代码的意图，在每次读取时都等于同一程序中其他状态的纯函数的计算结果，它就是派生的，无论这些状态在内存中还是在程序的持久化记录中。代码意图它等于什么，体现在它的名称、文档和读取方中。返回不同值的读取就是陈旧，而这正是本规则要防止的缺陷。

不是派生的存储值就是状态。示例包括来自用户或其他程序的输入，例如网络响应；未保留的事件的累积结果；当前时间；生成的 id；以及为使来源后续的变化不影响它而保留的副本，例如初始值或编辑前的内容。

相关工作：

- E. F. Codd，[A Relational Model of Data for Large Shared Data Banks](https://doi.org/10.1145/362384.362685)（1970），第 2.2 节：当某个关系「在任何时刻」（for all time）都能由对其他关系的运算得出时，它就是可推导的。把这样的关系存起来，代价是「额外的存储空间和更新时间」，换来的是「查询时间可能降低」。
- Bertrand Meyer，Object-Oriented Software Construction（第二版，1997），[统一访问原则（uniform access principle）](https://en.wikipedia.org/wiki/Uniform_access_principle)：模块不暴露一个值来自存储还是来自计算，因此所有者可以增加或去掉缓存，而读取方察觉不到。
- Andrew Hunt 和 David Thomas，The Pragmatic Programmer（1999），「The Evils of Duplication」一节中的 [DRY](https://en.wikipedia.org/wiki/Don%27t_repeat_yourself)：一条线的长度由它的两个端点计算得出，为性能而保留的缓存留在类内部。「系统中的每一项知识都必须有唯一、无歧义、权威的表示。」
- Martin Fowler，Refactoring 第二版（2018），[Replace Derived Variable with Query](https://refactoring.com/catalog/replaceDerivedVariableWithQuery.html)。
- Ben Moseley 和 Peter Marks，[Out of the Tar Pit](https://curtclifton.net/papers/MoseleyMarks06a.pdf)（2006），第 7.1.1 节和第 7.3.1 节：派生数据是偶然状态（accidental state）。在性能需要时，由逻辑部分声明它，由独立的基础设施维护它。
- React，[avoid redundant state](https://react.dev/learn/choosing-the-state-structure#avoid-redundant-state) 和 [caching expensive calculations](https://react.dev/learn/you-might-not-need-an-effect#caching-expensive-calculations)。Redux，[keep state minimal and derive additional values](https://redux.js.org/style-guide/#keep-state-minimal-and-derive-additional-values)。MobX，[computed values](https://mobx.js.org/computeds.html)。

### 检查方式

审查：标记新增或修改的、属于派生值且没有例外覆盖的存储值。标记没有单一所有者、无法判断它反映哪次输入，或陈旧结果到达了不处理它的读取方的缓存。一个值是否派生需要判断，因此没有门禁检查这条规则（[G.3](#g3)）。

<a id="g5"></a>
## G.5：不要嵌套条件表达式，操作数保持字面量级别

### 原因

条件表达式之所以一眼能读懂，是因为它把一个测试和两个值配在一起。测试或分支里再放一个条件表达式，就把第二个判断藏进了一个值里：读者必须推断哪个测试对应哪个值，而 `a ? x : b ? y : z` 这样的链读起来像一份分支清单，最后一项却悄悄覆盖了其余所有值。操作数如果自行计算、调用或构造出一个值，同样藏起了一步。

### 反例

```ts
export type Status = 'ok' | 'warn' | 'error'

export function statusLabel(status: Status): string {
  return status === 'ok' ? 'ok' : status === 'warn' ? 'warn' : 'error'
}
```

第二个测试是第一个表达式的假分支，读者要先判定第一个测试才能读到它。

### 示例

```ts
export type Status = 'ok' | 'warn' | 'error'

export function statusLabel(status: Status): string {
  if (status === 'ok') return 'ok'
  if (status === 'warn') return 'warn'
  return 'error'
}
```

每个测试各自独立，最后一行明显是剩下的情形。

### 替代方案

- 一串测试：返回或赋值的 `if` 语句，或对判别字段使用 `switch`。
- 每个分支一个值：按判别字段索引的查表，例如 `Record<Status, string>`。
- 超出注解所列形式的分支：在 `if` 选中的那个分支里计算它的值，只有被选中的分支才运行。

### 例外

- 操作数中包含的代码在被调用或被构造时才运行，而不是在操作数求值时运行：函数体、类属性初始化器、静态块。这些位置里的条件表达式不算又一层嵌套。
- 含有调用、`new`、`await` 或运算符的分支，例如 `host === undefined ? await resolveCwd(agent) : host.cwd`：条件表达式只对测试选中的分支求值（短路求值），因此该操作只在所在分支被选中时才运行。这样的分支要尽可能简单。这条例外不允许嵌套。

### 注解

允许的条件表达式形式是 `condition ? A : B`，例如 `enabled ? 'on' : 'off'`。

- `A` 和 `B` 是字面量级别：字面量、对值的引用（例如 `undefined`、`this` 或 `count`），或对它们的一次或连续多次属性访问、下标访问，例如 `entry.label` 或 `host.limits.maxBytes`。
- `condition` 是这类表达式之一，或对两个这样的表达式施加一个运算符，例如 `a === b` 或 `x || y`，前面最多加一个 `!`。
- 适用短路求值例外的分支如果是一次调用或一个 `new`（被调用方和参数都是字面量级别），或是对字面量级别的表达式施加一个运算符，前面最多加 `await` 或一个 `!`，就是尽可能简单的，例如 `await resolveCwd(agent)`、`!entry.isFile()` 或 `host.limits.maxBytes - reserved`。

超出这些形式的操作数需要判断读起来是否仍一目了然，由审查决定它是否还算字面量级别或还算简单（[G.3](#g3)）。

### 检查方式

`verify-no-nested-ternary` 拒绝 `scripts/no-nested-ternary.baseline.json` 没有记录的嵌套条件表达式。审查：标记超出注解所列形式的操作数。

<a id="g6"></a>
## G.6：不在基础设施中实现特定业务的诉求

### 原因

基础设施被所有业务共用，为单个业务加的分支、调用或参数会进入所有消费方的行为与契约，业务下线后还留下无法判断能否删除的代码。反向依赖还让基础设施依赖业务，使其无法独立启动、测试和替换，依赖图可能成环。

### 反例

```ts
export declare function prepareForBusinessA(source: string): void
export declare function renderNode(node: unknown, options: { businessACompact?: boolean }): void
export declare const businessAPublisher: { onSessionArchived(id: string): Promise<void> }

export async function handle(source: string, id: string, node: unknown): Promise<void> {
  if (source === 'business-a') prepareForBusinessA(source)
  await businessAPublisher.onSessionArchived(id)
  renderNode(node, { businessACompact: true })
}
```

三段分别按业务来源分支、直接调用业务成员、为单一业务加开关，都让基础设施知道了一个具体业务：删掉它时三段都要改，新增业务时分支会再长一遍。

### 示例

```ts
export interface Publisher { onSessionArchived(id: string): Promise<void> }
export declare const ctx: {
  effect(setup: () => () => void): () => void
  session: { registerPublisher(publisher: Publisher): () => void }
}
export declare const publisherA: Publisher

ctx.effect(() => ctx.session.registerPublisher(publisherA))
```

基础设施提供注册面或事件，业务在加载时经 ctx.effect 接入、随 disposer 移除；客户端 Slot、事件与服务注册表都是这种依赖反转的形式。

### 替代方案

- 反向调用：注册表提供 register(entry) 并返回 disposer，基础设施只持有接口与列表。
- 广播结果或串联决策：类型化事件，用 ctx.on() 订阅，用 ctx.waterfall() 串联。
- if/else 与专用控制参数：没有替代写法，直接删除；能力留在业务包，经注册面或事件接回。

### 例外

- 对所有业务同等生效的通用机制，例如排序、虚拟化、可访问性，不属于特定业务诉求。
- 配置值驱动的开关不算按业务名称分支；为单个业务命名的开关仍属于专用参数。

### 注解

基础设施指被多个业务共用、其行为被所有消费方继承的模块，包括 Host 核心服务与客户端公共包。特定业务诉求表现为：按业务来源、业务名或产品名分支；直接调用某个业务的模块或成员；为单一业务新增控制参数或开关。代码中出现业务名、产品名、外部系统名或实验代号，是识别信号。已知缺陷清单见[防御性模式](../defensive-patterns/general.zh.md#a-business-capability-owns-itself)，冲突时以更具体的规则为准。

### 检查方式

审查：标记基础设施中按业务来源或名称分支的判断、直接调用业务模块或成员的新依赖，以及只为单一业务新增的控制参数或开关；注册面与事件的实现不算。

<a id="g7"></a>
## G.7：在集成处将外部数据转换为领域类型

### 原因

外部系统可以更改字段、状态值或默认值，而不改变 DeepSeek Harness 的行为。在系统交互处处理这些差异，领域代码就能对所有来源应用同一套规则。

### 反例

```ts
export type Server = { url: string; disabled?: 'Y' | 'N' }

export function isEnabled(server: Server): boolean {
  return server.disabled !== 'Y'
}
```

即使调用方用 `isEnabled`，共享类型 `Server` 仍暴露供应商的标志。

### 示例

```ts
type VendorServer = { url: string; disabled?: 'Y' | 'N' }
export type Server = { url: string; enabled: boolean }

export function fromVendor(server: VendorServer): Server {
  return { url: server.url, enabled: server.disabled !== 'Y' }
}
```

适配器接收已校验的供应商数据。导入流程只看到领域字段 `enabled`。

### 注解

写入外部系统时，在同一集成处转回外部格式。只有一个来源时，转换函数就可能够用；确有需要时再加接口或注册表。仓库实例见 [LLM 适配器实操手册](../cookbook/adding-an-llm-adapter.zh.md)。

### 检查方式

审查：标记暴露来源专属字段的领域类型，以及解释来源专属状态码或默认值的领域代码。把来源标识当作数据传递，例如用于诊断，不违反此规则。

<a id="g8"></a>
## G.8：让类型无法表示无效状态

### 原因

如果一个类型允许无效组合，每个消费方都得知道应该拒绝哪些组合。让类型表达必须成立的约束，消费方就可以依赖它。

### 反例

```ts
export type Upload = { phase: 'idle' | 'running'; abort?: AbortController }
```

上传任务可以处于 `running` 阶段，却没有 `abort` 控制器。

### 示例

```ts
export type Upload =
  | { readonly phase: 'idle' }
  | { readonly phase: 'running'; readonly abort: AbortController }
```

`running` 变体要求有控制器。转换时替换整个变体，而不是原地改标签。

### 注解

输入需要运行时校验时，将它解析成能表达已校验约束的类型；无法得到合法值时，拒绝该输入。生命周期转换时，若输入类型未保证当前阶段合法，先检查阶段，再构造合法的下一变体。相互独立的事实用不同字段表示。

### 检查方式

审查：标记允许无效组合的类型、返回类型无法表达校验结果的解析函数，以及允许从非法阶段发起的转换。

<a id="g9"></a>
## G.9：变更输入后，按旧值的效果分级处理

### 原因

- 写入方改不到。某个已发布版本接受过这个值，所以它留在本次变更无法修改的地方：用户的 profile、产品旧版本自己写下的文件、旧版客户端发来的请求，或脚本。
- 对这个写入方来说，失败就是一次行为变化，而且通常是影响最大的一种。例如，一个字段被拒绝，读取它的插件就停止；必需插件停止，启动就失败。如果这个值原本没有效果，失败就是这次升级给该写入方带来的唯一变化。
- 只检查字段是否出现，会对后果不同的值给出同一个结论。全部拒绝，会让没有任何损失的写入方失败。全部忽略，会让另一些写入方依赖的效果静默消失。

### 反例

```ts
import z from '@deepseek-ai/schemastery'

export interface Config {
  target: string
  /** @deprecated Removed. */
  notify?: never
  /** @deprecated Removed. */
  dryRun?: never
}

export const Config = z.object({
  target: z.string().required(),
  notify: z.never(),
  dryRun: z.never(),
})
```

这个插件的旧版本在每次同步结束后向 `notify` 中的每个地址发送一条消息，并在 `dryRun` 为 `true` 时不写入任何内容。一个由旧版本保存的 profile 带有 `notify: []` 和 `dryRun: false`。这两个取值都没有要求任何行为，插件却加载失败。如果它是必需插件，应用就无法启动。

### 示例

```ts
import z from '@deepseek-ai/schemastery'

export interface Config {
  target: string
  /** @deprecated Removed. A nonempty list has lost its effect. */
  notify?: string[]
  /** @deprecated Removed. `true` is rejected because a sync would write to `target`. */
  dryRun?: false
}

export const Config = z.object({
  target: z.string().required(),
  notify: z.array(z.string()),
  dryRun: z.const(false),
})

/** Names of the removed fields whose effect this configuration has lost. */
export function lostEffects(config: Config): string[] {
  const lost: string[] = []
  if (config.notify !== undefined && config.notify.length > 0) lost.push('notify')
  return lost
}
```

`notify: []` 和 `dryRun: false` 没有效果，插件的加载结果与旧版本相同。非空的 `notify` 属于效果丢失：插件照常加载，`lostEffects` 给出字段名，插件可以据此告知 profile 的作者。`dryRun: true` 属于不可忽略，因为每次同步都会写入 `target`；schema 只拒绝这一个取值，插件加载失败。作者选择停掉整个插件，是因为同步就是它的全部工作。请求参数、CLI flag 或持久化字段按同样的方式分级。

### 替代方案

- 检查字段是否出现，例如 `z.never()` schema 条目或 `'notify' in input`：只检查有过效果的那些值，并按各自所属的档处理。
- 替代字段或 API 能够表达的旧值：在读取处把它转换过去。效果得以保留，因此无需告知写入方。

### 例外

- 没有任何已发布版本接受过的值不是旧值，例如缺失的引用对象、错误的类型或超出范围的数字。它按配置错误失败（[AGENTS.md](../../AGENTS.md)）。
- Session 日志及其他已发布的 Session 数据遵循[版本与状态规则](../session-format-status.zh.md)。
- 输出不在本规则范围内。停止产出已发布读取方仍在使用的值属于破坏性变更。把它记录到[升级指南](../../.agents/skills/dsh-create-upgrade-guide/SKILL.md)中。

### 注解

输入指代码从分开升级的写入方读取的值：插件 `Config` 字段，`@Remote`、SDK 或公共服务方法的参数，CLI（命令行界面）flag，环境变量，工具调用参数，持久化记录，manifest（元数据清单）字段，或代码收到的响应或事件载荷。

旧值指某个已发布版本接受过、本次变更不再兑现、且其写入方不在本次变更可修改范围内的值。本仓库内的消费方不属于这类写入方：同一变更会更新它们。

比较已发布版本拿到该值时的行为，与新版本忽略该值时的结果。每个旧值落入一档，每一档规定一个结果：

- 无效果：忽略该值不改变任何行为，因为已发布版本拿到该值与没有该字段时行为相同。例如空列表和显式写出的默认值。新版本的行为与已发布版本相同。它不失败，也不报告任何信息。
- 效果丢失：忽略该值会改变已发布版本的行为，但程序仍正确运行，且该值阻止的操作不会发生。例如要求多做一件事的值和选择语言的值。新版本不失败，且写入方能够得知该值已失去效果。
- 不可忽略：该值阻止了某个操作，例如关闭某项功能、禁止某个动作或设定上限，忽略它该操作就会发生；或者缺少该值程序无法正确运行。新版本不把该值当作不存在而继续运行，且写入方能够得知原因和替代方式。

按效果分级，不按取值的形式分级。如果已发布版本对 `false`、`0` 和空字符串的处理不同于字段缺失，它们就有效果。

每一档规定的是结果，不是手段。写入方以什么方式得知效果丢失或不可忽略的值，以及处理不可忽略的值时停到哪一级（单次调用、单个条目、单个插件或整个启动），由作者选择。变更说明写出每类旧值所属的档和所选的手段。如果处理停掉的范围超出受影响的调用或条目，变更说明还要写出范围更小的处理为什么不够。

效果丢失或不可忽略的值属于外部可感知的破坏性变更。把它记录到[升级指南](../../.agents/skills/dsh-create-upgrade-guide/SKILL.md)中。

### 检查方式

审查：如果变更移除了字段、参数、CLI flag 或变体，收窄了可接受的取值，把可选输入改为必填，或开始拒绝未知字段，标记没有说明所属档的旧值。标记导致失败或被报告的无效果值；把已移除的 `Config` 字段声明为 `z.never()` 会拒绝一切取值。标记导致失败的效果丢失值，以及变更没有说明写入方如何得知的效果丢失值。对不可忽略的值，标记没有说明手段的处理，以及停掉的范围超出受影响的调用或条目却没有说明理由的处理。一个值是否有过效果需要判断，因此没有门禁检查这条规则（[G.3](#g3)）。
