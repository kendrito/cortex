---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-10-18-workflow-phases-planned

[English](2026-10-18-workflow-phases-planned.md) | 中文

## 概述

将声明的工作流阶段计划记录为新的持久化 tool-workflow 会话事件。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-10-18-workflow-phases-planned
baseline: false
changes:
  - root: "event:tool-workflow/phases-planned"
    previous: null
    after: "989804e1cce0b1a123b06a54d5e7168cf980ff829006327c6b33cba9aebd9e2e"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

新记录使用 tool-workflow/phases-planned，在 tool-workflow/run-start 之后、任何成员开始之前写入（仅当 meta.phases 声明了标题）。旧读取方会拒绝包含此必需事件类型的日志（该事件未标记 ignorable）；消费工具、其不变量与 workflowRuns 投影在同一次变更中更新。未提供 meta.phases 的运行与之前写入完全相同的事件类型，且既有记录结构不变。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/workflow/tool-workflow/tests/projection.spec.ts packages/workflow/tool-workflow/tests/invariant.spec.ts：记录前 42 个测试通过。

<a id="dev-note"></a>
## 开发备注

无。
