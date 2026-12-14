# Agent Note: 通过 Windows 汇总检查要求覆盖率达标

Status: implemented
Archived: 2026-12-13

[English](2026-11-27-windows-coverage-verdict.md) | 中文

## 问题

Windows 构建和原生进程测试通过，并不表示每个受支持文件在 Windows 上都达到了覆盖率阈值。覆盖率检查尚未完成或已失败时，拉取请求不能因为其他必需检查通过而获准合并。

## 决策

[Windows 工作流](../../../../.github/workflows/ci-windows.yml)将 `windows-coverage` 矩阵和 `windows-coverage-report` 都列为 `windows checks passed` 的直接依赖。两个分片运行测试，报表作业合并结果并检查每个文件的覆盖率是否达到 100%。这项决策仅取代[原生 Windows CI 决策](2026-08-08-native-windows-pull-request-ci.zh.md)中对覆盖率的例外处理。构建作业中的观察性步骤仍在失败时报告警告，不会使该作业失败。

## 考虑过的替代方案

**在分支保护中逐项要求覆盖率检查通过。** 这种方式也能在覆盖率失败时阻止合并，但会让规则集依赖包含 Node 版本和分片编号的检查名称。使用名称稳定的汇总检查后，这些检查改名无需修改规则集。

## 后果

即使其他必需的 Windows 作业均已通过，汇总检查也会等待覆盖率结果。任一分片失败，即使报表作业因此跳过，汇总检查也会失败。两个分片均通过但报表发现某个文件的覆盖率未达标时，汇总检查同样失败。分片和报表日志可用于定位失败的检查。
