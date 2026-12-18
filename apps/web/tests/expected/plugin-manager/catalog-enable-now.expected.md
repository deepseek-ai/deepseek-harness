Controlled Host catalog/install/enable responses; no package process or profile mutation.
Catalog metadata: DSH target source and version omitted
- term: 代码来源
- definition: 未安装
- term: 包名
- definition:
  - code: "@deepseek-ai/dsh-subagent-codex"
@deepseek-ai/dsh-subagent-codex
- dialog "已安装":
  - button "关闭"
  - status: 已安装
  - paragraph: Codex 子智能体
  - paragraph: 版本 1.0.0
  - paragraph: "@deepseek-ai/dsh-subagent-codex@1.0.0"
  - button "查看安装详情"
  - button "立即启用"
Before click: enable requests = 0
After click: enable request = selected package, true; dialog closed
Catalog metadata: DSH target source and version omitted
- term: 代码来源
- definition: 未安装
- term: 包名
- definition:
  - code: "@deepseek-ai/dsh-subagent-claude-code"
@deepseek-ai/dsh-subagent-claude-code
- dialog "已安装":
  - button "关闭"
  - status: 已安装
  - paragraph: Claude Code 子智能体
  - paragraph: 版本 1.0.0
  - paragraph: "@deepseek-ai/dsh-subagent-claude-code@1.0.0"
  - button "查看安装详情"
  - button "立即启用"
Before click: enable requests = 0
After click: enable request = selected package, true; dialog closed
