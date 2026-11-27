# Agent Note: 通过 Windows 汇总检查要求覆盖率达标

Status: implemented

[English](2026-11-27-windows-coverage-verdict.md) | 中文

## 问题

Windows 构建和原生进程测试通过，并不表示每个受支持文件在 Windows 上都达到了覆盖率阈值。覆盖率检查尚未完成或已失败时，拉取请求不能因为其他必需检查通过而获准合并。

## 决策

[Windows 工作流](../../../../.github/workflows/ci-windows.yml)将 `windows-coverage` 列为 `windows checks passed` 的直接依赖。这项决策仅取代[原生 Windows CI 决策](2026-08-08-native-windows-pull-request-ci.zh.md)中对覆盖率的例外处理。构建作业中的观察性步骤仍在失败时报告警告，不会使该作业失败。

## 考虑过的替代方案

**在分支保护中单独要求覆盖率作业通过。** 这种方式也能在覆盖率失败时阻止合并，但会让规则集依赖包含 Node 版本的作业名称。当规则集仅通过名称稳定的汇总检查要求 Windows 覆盖率达标时，覆盖率作业改名无需修改规则集。

## 后果

即使其他必需的 Windows 作业均已通过，汇总检查也会等待覆盖率结果。覆盖率作业保留独立的结果和日志供诊断；覆盖率失败时，汇总检查也会失败。
