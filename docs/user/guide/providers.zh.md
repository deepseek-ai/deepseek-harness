# 配置模型

[English](providers.md) | 中文

本指南假定你已按照[根 README](../../../README.zh.md#run)启动 Web UI。模型变更会在下一次请求时生效，不需要重启服务器。

## 配置 DeepSeek

打开**设置 → 模型**。DeepSeek API 卡片提供一个 API 密钥字段；输入密钥并保存。

![模型页：DeepSeek 卡片，及其下方的添加模型提供商入口](providers-models-page.zh.png)

密钥是只写的。保存后，页面只会收到脱敏描述符，永远不会收到明文密钥。密钥存储在 `$DSH_HOME/.credentials.yaml` 中，settings 只保留它的凭据引用。

保存了密钥且使用默认端点时，DeepSeek 的模型跟随 DeepSeek API 发布的列表。第一次需要模型时加载列表，使用期间约每十分钟在后台刷新一次，无法加载时退回内置模型。编辑**模型**一节会改用你自己的列表，不再跟随发布的列表；点**恢复默认**会重新跟随并重新加载。使用发布的列表时，卡片上显示的是内置模型，因此新发布的模型只出现在模型选择器中。列表、兜底和门控规则见 [API key 提供方参考](../../../packages/llm/llm-deepseek-api-key/README.zh.md)。

## 添加第三方提供商

选择**添加模型提供商**。卡片默认打开在**第三方模型提供商**：选取 dsh 自带的提供商——列表显示的是提供商 id，例如 `anthropic`、`openai`、Kimi 对应的 `moonshotai`、GLM 对应的 `zai`——输入其 API 密钥并保存。已安装目录会提供端点、协议和模型列表。

认证 **?** 说明已保存凭据的优先级和环境后备。密钥留空时，使用已保存凭据，或尝试读取列出的环境变量。绿色提示标明已检测到环境变量。黄色提示表示未检测到凭据变量；请输入 API 密钥或配置列出的变量。状态未确认表示读取失败。检测不验证凭据，也不测试连接。AWS profile 和 Google 应用默认凭据等提供商管理的凭据文件不在检查范围内。没有原生密钥认证的提供商（例如 `openai-codex`）不显示密钥字段，除非 profile 显式指定了凭据引用。

已保存的密钥显示为只读文字：脱敏预览，后面是**更换 API 密钥**和**清除 API 密钥**两个图标按钮。预览保留第一个连字符或下划线之前的标识，以及密钥的前五、后四个字符，但中间必须至少隐藏八个字符；否则整串和标识全部显示为点。计数使用 Unicode 码点。已保存的密钥本身不能显示、复制或局部编辑。要替换它，点**更换 API 密钥**，键入或粘贴完整的新密钥，再点**保存**。焦点离开该字段或按 Enter 时，通过校验的草稿恢复为只读文字，全部显示为点；再点**更换 API 密钥**可继续修改。格式有误的草稿连同报错留在输入框中。清空草稿会保留已保存的密钥。要移除存储覆盖并使用环境认证，点**清除 API 密钥**，再点**保存**。保存前，**取消**会保留密钥。删除被拒绝时，设置保持不变。密钥已删除但设置失败时，警告会说明此删除无法撤销；可重试**保存**完成配置更新，或**关闭**并保留部分提交结果。清除共享凭据会影响使用同一引用的全部功能。没有环境凭据时，清除后提供商将没有认证。环境后备使用**留空使用环境认证**占位文字，输入留空时显示一条检测提示。点**清除 API 密钥**后，在点**保存**之前，空输入框只显示**留空使用环境认证**占位文字。下方不显示提示，因为已保存的密钥此时仍遮住环境凭据的状态。其他非空输入不显示认证状态文字。地址配置变量显示在**基础 URL**下方，不计作凭据。

可编辑的密钥草稿非空时，输入框内显示眼睛按钮。选择**显示密钥**检查当前输入，选择**隐藏密钥**重新遮住输入。修改输入或恢复为只读文字后会重新遮住密钥。原生密码框不提供剪切；可选中草稿后按 Backspace 清空，或显示明文后再剪切。已保存凭据仍保持只写。

## 添加自定义模型 API

对于中转站、公司网关、自建服务器或已安装目录中不存在的提供商，把卡片切换到**自定义模型 API**。提供小写 Provider ID、基础 URL、API 协议、凭据和至少一个模型。**API 协议**必须选网关实际使用的那一种，选择框提供四种：OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 和 Gemini API，在当前 profile 的 `cordis.patch.yml` 中分别存为 `openai-completions`、`openai-responses`、`anthropic-messages` 和 `google-generative-ai`。Gemini API 的基础 URL 包含 API 版本，例如 `https://gateway.example/v1beta`。一个提供商只使用一种协议，网关同时提供两种时需要建两个提供商。

![自定义模型 API 表单：Provider ID、显示名称、API 地址、API 协议、API 密钥](providers-custom-form.zh.png)

Provider ID 是永久的，因为请求、已保存会话、模型默认值和凭据引用都会使用它。如需重命名提供商，请添加新提供商并删除旧提供商。显示名称、基础 URL、协议、凭据和模型仍可编辑。

### 探测模型

在**模型**一节中选择**获取可用模型**，即可询问端点它提供哪些模型。请求使用表单当前的 API 地址、协议和密钥，已保存的提供商则用已存储的密钥；响应会打开一个可搜索的选择框，列表中已有的模型默认勾选，搜索后勾选要添加的模型、取消勾选要移除的模型，再点**更新列表**。端点未列出的已配置模型保持不变。保存或创建提供商之前不会存储任何内容。

探测读取的是常见网关公开的列表格式，但并非每个端点都用这些格式作答，所以它只是便利手段而非保证：探测失败或列表为空时，手动添加模型 ID 即可，效果完全一样。内置提供商一律由已安装目录作答，即使其 API 地址指向网关也是如此，要查看网关实际提供的模型，请通过自定义提供商探测。

## 选择模型

已配置的提供商会出现在模型选择器中。选择模型也会将其设为新会话的默认值。已发送过请求的会话会保留自身日志中记录的模型。

在**设置 → 模型**中编辑提供商，按住一个折叠的模型行拖动，即可调整该提供商内的模型顺序；展开的模型需先收起才能拖动。调整顺序需要鼠标。保存会保留顺序；取消会放弃修改。模型选择器会按该提供商保存的顺序列出模型。

如果已保存默认值指向已删除的提供商，输入框会显示**选择模型**，并在选择其他模型前阻止输入。

<a id="auxiliary-models"></a>
### 辅助模型

在**设置 → 模型 → 辅助模型**中选择共用的默认模型和推理等级。在配置档的 `cordis.patch.yml` 中，设置 `auxiliary-model` 行的 `config.model` 和 `config.reasoningEffort`。默认的 `automatic` 优先查询账号提供的 DeepSeek Flash，其次是 API 密钥提供的 Flash。设置 `config.candidates` 可以更改依次查询的提供商和模型组合。若所有候选模型都未列在对应提供商的目录中，任务使用主模型。远程目录不可用时，DeepSeek 可以使用缓存或内置列表。适配器返回错误或请求失败时，任务停止。

如需为某项任务单独设置模型或推理等级，打开**插件**，选择已启用的插件，再打开**设置**页签。每项任务都可使用辅助模型、主模型或指定的模型。根据首条消息生成标题时，打开**插件 → 会话标题**。启用**随对话更新的标题**后，可在该插件的设置中修改同一项偏好。

使用 YAML 时，在对应的 `auxiliary-model-<任务名>` 行中设置 `config.model`。选择 `primary` 可跟随当前对话选用的主模型，选择 `auxiliary` 可跟随共享辅助模型。要固定模型，请指定提供商和模型。使用 `config.reasoningEffort` 单独设置推理等级。两种标题策略共用 `auxiliary-model-session-title`。参见[补丁示例](../../../packages/llm/auxiliary-model/README.zh.md#use-this-package)。

任务自身指定的推理等级优先。若所选模型不支持该等级，请求会在发送前失败。未单独指定等级时，会话标题和翻译使用模型支持的最低等级。时间线和自动审查仅在使用辅助模型时继承共用等级。若模型不支持继承的等级，服务会发出警告并使用适配器默认值。

会话标题、时间线报告以及使用**所选模型**的翻译默认使用辅助模型。内容可能会发送到其他提供商并在该处计费，时间线报告还会发送对话历史。自动审查默认使用主模型。更换审查模型后，新模型将决定是否允许工具以完全访问权限运行。

**会话日志上传。** 即使对话使用本地或第三方模型，生成标题的请求也可能发给 DeepSeek。**设置 → 通用设置 → 数据管理 → 在使用官方模型 API 时上传 Session Log** 默认开启。开启时，携带活跃会话 ID 且符合上传条件的 DeepSeek 请求除了任务输入，还可能包含待上传的会话事件和环境信息。这适用于标题、时间线报告和自动审查。模型翻译请求不携带会话 ID。关闭此开关后，额外的日志上传会停止，各项任务仍会向所选提供商发送自身的输入。

## 进阶配置

自动生成的[插件配置目录](../../config-catalog.zh.md)列出每个插件的所有受支持字段与默认值；[`dsh-llm-pi-ai`](../../config-catalog.zh.md#deepseek-aidsh-llm-pi-ai) 就是本页所配置的那个提供商段落。[`dsh-llm-pi-ai`](../../../packages/llm/llm-pi-ai/README.zh.md) 和 [`dsh-llm-deepseek`](../../../packages/llm/llm-deepseek/README.zh.md) 参考文档负责直接 `cordis.patch.yml` 配置、目录解析、推理控制、凭据与适配器错误。

::: tip 其他设置
模型页提供 API 密钥、显示名称、API 地址、API 协议，以及每个模型的 ID、显示名称、上下文窗口、最大输出 token 数和输入类型；内置提供商和自定义模型 API 提供商的模型还可以在这里设置推理等级。**高级设置**下的**重试策略**选择只重试临时错误还是重试所有错误；只重试临时错误时，还可以设置重试次数上限和计入重试的错误码。请求兼容性开关、请求头、超时和重试退避在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中设置，也就是模型页写入的同一份文档。可以直接编辑它；浏览器与服务器在同一台机器时，也可以点击设置页顶部的**打开配置文件**打开它。适配器会在下一次请求时重新读取，无需重启任何东西。下面各小节介绍多数网关会用到的字段。

按常规方式通过 `dsh web` 启动 Web UI 时，`<profile>` 就是 `web`，完整路径为 `$DSH_HOME/profiles/web/cordis.patch.yml`。如果使用自定义 profile，请替换为启动时指定的名称。
:::

### 图片输入

在**设置 → 模型**中编辑提供商，展开该模型的**模型选项**。**输入类型**独占容量字段下方的一行。对于支持图片的模型，勾选**图片**并保存。没有继承图片能力的新自定义模型默认勾选**文本**。至少保留一种输入类型；仅图片模型需先勾选图片，再取消文本。

复选框将 pi-ai 模型的选择保存为 `input`，将直连 DeepSeek 适配器的选择保存为 `inputModalities`。也可以在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中编辑模型；例如，以下自定义 pi-ai 提供商声明了一个纯文本模型和一个视觉模型：

这些示例展示 profile patch 中的配置字段。Cordis 配置覆盖会替换完整条目配置；编辑已有覆盖项时，请保留其他 provider 和字段。

```yaml
- id: llm-pi-ai
  config:
    providers:
      my-gateway:
        apiKeyEnv: GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://gateway.example/v1
        models:
          - id: legacy-chat
          - id: vision-preview
            input: [text, image]
```

Pi-ai 的 `input` 接受 `text` 和 `image`，且只作用于该模型。显式的非空选择优先。省略或为空的 `input` 先继承已安装目录的输入类型，再回退到路由的 `defaultInput`，后者默认为 `[text]`。复选框会显示这些继承值，仅打开模型行不会保存覆盖值。

在 DeepSeek 编辑器中添加的模型默认同时勾选文本和图片，并保存这两项。DeepSeek 将省略的 `inputModalities` 视为纯文本，并拒绝空列表。取消图片还会移除该模型的 `imagePixelBudget` 和 `imageTargetBytes`，因为 DeepSeek 拒绝纯文本模型上的图片限制。以后重新启用图片且需要自定义限制时，需再次设置这些限制。

修改复选框后如需恢复继承，可在 `cordis.patch.yml` 中移除模型的 `input` 或 `inputModalities` 字段。**恢复默认**会移除整个模型目录覆盖，包括其他模型编辑，因此仅在需要恢复整个目录时使用。

如果你手动录入的模型全都接受图片，可以在路由上设置一次回退值，不必逐个模型写：

```yaml
- id: llm-pi-ai
  config:
    providers:
      vision-gateway:
        apiKeyEnv: GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://vision.example/v1
        defaultInput: [text, image]
        models:
          - id: first-model
          - id: second-model
```

`defaultInput` 是回退值而不是覆盖值，默认为 `[text]`：在内置提供商上，它只为其目录未描述的模型作答，因此绝不会把目录中本就具备图片能力的模型的该能力去掉。要收窄这类模型，请用它自己的 `input`。内置提供商没有显式 `models` 列表时，写在 `modelOverrides` 下，以模型 id 为键：

```yaml
- id: llm-pi-ai
  config:
    providers:
      anthropic:
        modelOverrides:
          claude-sonnet-4-6:
            input: [text]
```

在 pi-ai 配置中，除模型自身的 `input` 外，每个列表都至少要写一项模态；模型自身的空列表与省略它同义。未知模态在任何位置写入都会被拒绝。

这两个字段都是对你端点的断言，而不是对它的检查。声明了端点并不提供的图片能力的模型不会在这里被拦下，改由提供商拒绝该请求。

### DeepSeek 账号的模型

已登录 DeepSeek 账号的模型列表来自账号服务，因此模型页不为它提供模型编辑器。要调整单个模型，在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中使用 `modelOverrides`；字段与 DeepSeek 的 `models` 条目相同，未设置的字段沿用列表中的值：

```yaml
- id: llm-deepseek-account
  config:
    modelOverrides:
      deepseek-flash:
        contextWindow: 524288
        maxTokens: 131072
```

需要更新版 DeepSeek Harness 的模型会以 `CLIENT_UPGRADE_REQUIRED` 失败，并写明需要安装的版本。列表、兜底和门控规则见[账号提供方参考](../../../packages/llm/llm-deepseek-account/README.zh.md)。

### 推理等级

对于声明了推理等级的模型，模型选择器会提供**推理等级**菜单。内置提供商的模型从已安装目录继承其等级，DeepSeek 的模型沿用适配器提供的等级。手动录入的模型在添加等级之前不声明任何等级，因此模型菜单里不会出现推理等级项，由端点自身的默认值决定模型是否思考。

内置提供商和自定义模型 API 提供商都可以在**设置 → 模型**中声明等级：编辑该提供商，展开该模型的**模型选项**，然后打开**推理等级**。默认带有 low、medium、high 三行；只有模型支持关闭思考时才添加 off 行。每行把一个档位与发送给它的 **API 参数值**配成一对，参数值默认与档位名相同；只有模型提供商的 API 文档写法不同时才需要修改。off 行的 API 参数值可以留空；只有端点需要用某个值来关闭思考（例如 `none`）时才填写。按端点支持的档位增删行，至少保留一个 off 以外的档位，然后保存。使用 Gemini API 协议的自定义提供商只接受 minimal、low、medium、high、xhigh，参数值固定为档位名，且没有 off。为内置提供商的模型声明的等级会取代它继承的等级。关闭开关会删除该声明，内置提供商的模型随即重新继承其等级。

模型页会把 `reasoningEfforts` 写入 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`，也可以直接在其中声明等级：

```yaml
- id: llm-pi-ai
  config:
    providers:
      my-gateway:
        apiKeyEnv: GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://gateway.example/v1
        reasoning: high
        models:
          - id: my-reasoner
            reasoningEfforts:
              off:
              high: high
              max: max
```

每个键都是菜单提供的一个等级，其值是在协议上以 `reasoning_effort` 发送的写法，因此 `max: xhigh` 可以为自有一套词汇的网关重命名某个等级。只有模型支持关闭思考时才声明 `off`；它是唯一可以留空的等级。路由的 `reasoning` 是会话尚未选择等级时采用的等级。未设置时，声明了 `off` 的模型从 off 开始，其他模型没有起始等级。在选择器中选定某个等级后，它会与模型一起保存为新会话的默认值。

留空的 `off` 发送什么取决于路由的 API 协议：`openai-responses` 发送 `reasoning.effort: "none"`，`anthropic-messages` 发送 `thinking: {type: disabled}`，`openai-completions` 什么都不发送，这只能让「按请求才思考」的模型停下来。在两种 OpenAI 协议上，给 `off` 一个值则改为发送该值。模型拒绝这一指令时，选择 off 或未指定等级的请求都会失败，应从该模型删除 `off`。未声明 `off` 时，未指定等级的请求在 `openai-responses`、`anthropic-messages` 和 `openai-completions` 上不带任何推理参数，等级由端点决定。例外是 `compat.thinkingFormat` 的 `zai`、`qwen`、`qwen-chat-template` 三个取值和 Gemini 协议：无论是否声明 `off`，它们都会发送各自的关闭字段或最低等级。在 `openai-completions` 上，对于「不明确关闭就会思考」的模型——例如 OpenAI 兼容网关后面的 DeepSeek V4——需要 `compat.thinkingFormat: deepseek`：它让 `off` 发送 `thinking: {type: disabled}`，其他每个等级则在 effort 之外再发送 `thinking: {type: enabled}`：

```yaml
        models:
          - id: deepseek-v4-pro
            compat:
              thinkingFormat: deepseek
            reasoningEfforts:
              off:
              high: high
              max: max
```

网关并不提供推理能力的内置提供商模型，可在 `modelOverrides` 下用 `reasoningEfforts: false` 去掉其等级；之后再为它选择等级会被拒绝并报 `UNSUPPORTED_REASONING_EFFORT`。DeepSeek 自身的路由不需要以上任何配置：其模型在选择器中已经提供 `low`、`high` 和 `max`，`llm-deepseek.reasoningEffort` 设置选择器的起始默认值；`off` 只作为该默认值出现在选择器中：

```yaml
- id: llm-deepseek
  config:
    reasoningEffort: max
```

### 请求兼容性

网关可能持有可用的密钥、地址也通得到，却仍然拒绝每一个请求。pi-ai 依据端点的 URL 决定请求的形状——系统提示词由哪个角色承载、输出上限写在哪个字段、思考级别如何传输——而对于它无法识别的地址，会当作 OpenAI 本身来对待。多数 OpenAI 兼容网关至少会拒绝 OpenAI 所接受的某一样东西。

其中两样占了绝大多数。在 `openai-completions` 上，输出上限写作 `max_completion_tokens`，只认 `max_tokens` 的服务端会拒绝。在 Responses 协议上，声明了推理能力的模型，其系统提示词会以 `role: "developer"` 发出，很多网关直接拒绝；`openai-completions` 只对 `api.openai.com` 发送该角色，对其他地址发送 `system`。表单里没有这两个字段；请在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 的路由上更正：

```yaml
- id: llm-pi-ai
  config:
    providers:
      my-gateway:
        apiKeyEnv: GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://gateway.example/v1
        compat:
          maxTokensField: max_tokens
        models:
          - id: my-model
```

路由的 `compat` 是其模型的默认值，模型自身的则逐字段胜出，因此更正某一个模型无需重述整条路由：

```yaml
        models:
          - id: my-model
          - id: my-reasoner
            compat:
              thinkingFormat: deepseek
```

两者都未设置的字段，沿用已安装 catalog 为该模型记录的值；catalog 也未描述的，落到 pi-ai 的检测。凡是写下的开关都要给值：冒号后留空的键（`supportsDeveloperRole:`）会被拒绝而不是被忽略，因为空值会抹掉 catalog 已知的信息，却又没有给出任何替代。任何协议都不接受的名字同样会被拒绝，报错会列出可用的那些。

每个开关归属于声明了它的那些协议，因此在某个 `api` 上合法的开关，在另一个上可能被拒绝——报错会点名该协议实际提供哪些。与上面的 `input` 一样，开关陈述的是关于你的端点的一个断言，而不是对它的检查：设置一个网关其实并不需要的开关，只是发出一个不同的请求而已。

全部开关、各自接受的取值，以及接受它们的协议，都列在[生成的 `dsh-llm-pi-ai` 配置参考](../../config-catalog.zh.md#deepseek-aidsh-llm-pi-ai)的 `PiAiCompatProfile` 之下——该参考派生自源码，因此不会落后于适配器实际接受的内容。

### 由部署方提供的提供商

部署方可以把提供商条目写入 home patch（`$DSH_HOME/cordis.patch.yml`），从而为这台机器上的每个 profile 提供提供商。每个条目对应一个提供商：`provider` 是它的 ID，与它并列的是该提供商在 profile 自身文件中使用的同一组字段。

```yaml
- insert:
    - id: llm-pi-ai-team-gateway
      name: '@deepseek-ai/dsh-llm-pi-ai/provider'
      config:
        provider: team-gateway
        displayName: Team Gateway
        apiKeyEnv: TEAM_GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://gateway.example/v1
        models:
          - id: team-model
```

模型页把这类提供商与你自己的提供商并列列出，打开后显示部署方为它配置的设置。它不能在此删除。你可以为它填写自己的 API 密钥；修改其他字段会在保存时被拒绝，因为该提供商保存在部署方的文件中。你自己的提供商仍保存在 profile 的文件中，部署方替换其文件时不受影响。一个提供商 ID 只对应一份配置，因此两个文件使用同一个 ID 时，部署方的条目生效，你的同 ID 提供商不显示，待部署方移除其条目后重新生效。部署方若要提供你自己也可能配置的厂商，应给条目使用独立的 ID 并设置显示名称。只有与内置提供商同名的 ID 才取得该提供商的地址和模型；其他 ID 需要像示例那样声明 `api`、`baseURL` 和 `models`。

## 排错

- **`MISSING_CREDENTIAL`**：通过模型页存储提供商密钥，或提供被引用的环境变量。
- **`UNKNOWN_MODEL`**：选择已配置的模型，或向自定义提供商添加缺失的模型。
- **内置提供商无法提供手动添加的模型**：内置目录没有收录该模型，而该提供商的模型使用不止一种 API 协议，dsh 无法判断新模型使用哪一种。请改用**自定义模型 API**添加该模型，填写该提供商的 API 地址和该模型端点使用的协议。
- **获取可用模型返回 401**：检查密钥。模型发现按提供商的 API 协议请求对应的列表端点：两种 OpenAI 协议用 Bearer 密钥请求 `GET {baseURL}/models`，Anthropic Messages 用 `x-api-key` 请求 `GET /v1/models`，Gemini API 用 `x-goog-api-key` 请求 `GET {baseURL}/models`。对于不提供列表端点的服务，请手动输入模型。
- **获取可用模型提示既没有 `data` 数组也没有 `models` 对象**：端点返回的列表格式不在探测的读取范围内。请手动输入模型。
- **密钥与地址都正确，网关却拒绝每一个请求**：它的请求形状与 OpenAI 不同。先在 `openai-completions` 路由上设 `compat.maxTokensField: max_tokens`，在 Responses 路由上设 `compat.supportsDeveloperRole: false`。
- **只有推理模型失败**：在 Responses 路由上，pi-ai 把它们的系统提示词以 `developer` 角色发出，而网关拒绝该角色；设 `compat.supportsDeveloperRole: false`。`api.openai.com` 以外的 `openai-completions` 路由发送 `system`；网关要求 `developer` 时设 `compat.supportsDeveloperRole: true`。
- **手动录入的模型没有推理等级菜单**：该模型没有声明任何等级。在该模型的**模型选项**中打开**推理等级**，或在 `cordis.patch.yml` 中给该模型加上 `reasoningEfforts`。
- **请求因模型拒绝 `none` 或关闭思考而失败**：该模型声明了 `off`，但不支持关闭思考。在**模型选项**中删除它的 Off 行，或从它的 `reasoningEfforts` 中删除 `off`。然后在模型选择器里为该模型重新选择一个推理等级：之前选过的 Off 仍然保存着，替换之前请求会以 `UNSUPPORTED_REASONING_EFFORT` 失败。
- **`off` 无法让 DeepSeek 模型停止思考**：在 `openai-completions` 上，留空的 `off` 不发送任何推理字段，默认思考的端点就继续思考。请在模型或路由上设置 `compat.thinkingFormat: deepseek`。
- **网关后的 Claude 模型在 skill 或插件添加工具后，以 thinking `signature` 无效拒绝请求**：路由在 `tools` 中发送了变化后的工具列表，端点拒绝在此前列表下生成的 thinking 块。网关转发 Anthropic 的 `tool_addition` 块和 `inline-tools-2026-09-15` beta 时，在路由或模型上设置 `compat.supportsMidConvoSystemMessages: true` 和 `compat.supportsMidConvoToolChanges: true`。此后工具列表保持不变，每次变化在后续消息中发送。
- **内置 Anthropic 提供商后面的网关在工具变化后拒绝 `tool_addition` 或 `tool_removal`**：已安装目录声明该模型接受历史中的工具变化，而网关不转发它们。在路由上设置 `compat.supportsMidConvoToolChanges: false`；此后路由在每次请求中发送当前工具列表。
- **自定义路由上的 Gemini 3 或更新模型不按所选推理等级思考**：对于已安装目录未收录的模型，pi-ai 根据模型 ID 识别 Gemini 版本。遇到无法识别的 ID（例如 `gemini-helium`），它会按 Gemini 2.5 的请求形式发送 token 预算，且不带工具调用 ID。在模型上设置 `compat.thinkingConfig: level` 和 `compat.requiresToolCallId: true`。
- **某个 compat 开关因没有值而被拒绝**：冒号后什么都没写。给它一个值，或删掉该键以沿用已安装 catalog 的值。
- **图片在发送前被拒绝**：该模型未声明图片模态。请给自定义提供商的模型加上 `input: [text, image]`；在 DeepSeek 自身的路由上，请从配置的目录中选择支持图片的条目（默认为 `deepseek-flash`），并确认网关提供该模型且支持图片输入。
- **提供商提示图片尺寸超限。** 在 `cordis.patch.yml` 的 pi-ai 提供商配置中，将 `requestImageMaxDimension` 设为端点对宽度和高度都接受的像素上限。省略该设置时，宽高分别采用模型目录中的上限，缺失的上限默认为 2000 像素。
- **提供商提示模型不支持图片。** 检查模型的 `input` 和路由的 `defaultInput`，从启用图片的那一项中移除 `image`，然后开启新会话。原会话的日志里仍有这张图片，继续发送可能再次失败。
