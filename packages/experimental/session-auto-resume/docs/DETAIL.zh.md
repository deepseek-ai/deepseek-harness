当 DSH 在 agent 工作期间重启时，此插件会替你继续被中断的会话。正常重启后会自动继续；如果上一次 DSH 进程启动后很快就退出（例如反复崩溃重启），则会先询问你。

![“会话恢复”卡片询问要继续哪些被中断的会话，随后显示恢复进度](images/preview.zh.svg)

## 使用方法

在“插件 → 更多（实验性）”中打开此插件；如果安装过树外插件 `@turtle1999/session-auto-resume`，请先关闭它。之后，所有正在运行回合的会话都会被记录。打开插件前已经在运行的会话不会被继续。

重启后，每个被中断的会话都会收到下面这条消息，agent 随后继续工作：

```text
The Harness was restarted while you were working in this session. The user wants you to continue the previous work. Review the conversation, check the outcome of any interrupted tool calls before repeating them, and continue from where you stopped. Subagents that were running were interrupted too and will not reply on their own; continue them or delegate again if you still need their results.
```

未完成的工具调用会先得到一个错误结果，让 agent 知道它们没有完成。如果你在插件之前已经在该会话中发起了新回合，插件不会再发送这条消息。

需要你决定时，窗口右上角会出现“会话恢复”卡片。所有被中断的会话默认都已勾选。取消勾选不想继续的会话，然后点击“继续所选”，或点击“全部不继续”。会话较多时，卡片只提供“全部继续”和“全部不继续”。之后卡片会显示进度和每个会话的状态，并保留结果直到你点击“关闭”，页面刷新或再次重启后也会保留。

最后一个回合已完成、失败或被你取消的会话不会被继续。subagent 会话也不会被继续，由其父 agent 决定是否重新委派。

## 设置

在 profile 的 `cordis.patch.yml` 中覆盖该行；省略的键保留默认值：

```yaml
- id: session-auto-resume
  config:
    policy: resume
    unsettledPolicy: ask
    settleMs: 60000
    concurrency: 2
    selectionLimit: 10
```

| 配置项 | 默认值 | 含义 |
|---|---|---|
| `policy` | `resume` | 正常重启后：`resume`、`ask` 或 `off` |
| `unsettledPolicy` | `ask` | 上一次进程启动后 `settleMs` 内就退出时：`resume`、`ask` 或 `off` |
| `settleMs` | `60000` | 进程需要运行多少毫秒，之后的退出才算正常重启 |
| `concurrency` | `2` | 同时恢复的会话数上限 |
| `selectionLimit` | `10` | 卡片中逐个列出的会话数上限 |

要手动终止重启循环，可把两个策略都设为 `off`，或关闭此插件。

## 限制

- 使用 `policy: resume` 时，停止 DSH 并不会终止工作：下次启动时会继续。如需每次重启都确认，请使用 `policy: ask`。
- 每个被继续的会话都会开启一轮新的 agent 回合，会产生模型调用费用。
- 崩溃前一刻才开始的回合可能不会被继续。恢复失败后不会重试。
- 每个 DSH 主目录只运行一个 DSH 进程。
