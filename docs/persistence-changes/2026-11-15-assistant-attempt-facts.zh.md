---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-15-assistant-attempt-facts

[English](2026-11-15-assistant-attempt-facts.md) | 中文

## 概述

为助手尝试事件新增可选的单次尝试信息：该步骤内从一开始计数的尝试序号、该尝试未提交消息的原因、该步骤模型部分的已用时间，以及该步骤累计的令牌用量和已流式输出的字符数。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-15-assistant-attempt-facts
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-09-16-session-format-v4"
    after: "0bdc8f439ad43c0d5b32f7b75dd8e647963200b6d9a0c93701e60cb60da5e05d"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

这五个属性都是事件主体上的可选新增项，由代理循环在结算一次未提交界面消息的尝试时写入（提供方失败、流故障、没有可见文本的取消，或步骤限制）。此变更之前写入的日志不含这些属性，无需修改即可继续有效。没有任何校验器、迁移、重放路径或模型历史推导读取这些新属性，因此旧版读取方会忽略它们且重放不变，新版读取方把缺失视为没有记录该信息。`stepUsage` 的值复用现有的令牌用量类型。事件判别符、必需属性和会话格式版本均不变，因此该根属于同版本变更。

<a id="verification"></a>
## 验证

agent-loop 的步骤预算测试套件断言已结算尝试上记录的尝试序号、原因、已用时间、用量和字符总数，session 与 agent-loop 测试套件重放不含这些属性的尝试事件。持久化变更检查在本记录写入之前仅报告该根上的可选属性新增，写入之后接受该根记录的摘要。

<a id="dev-note"></a>
## 开发备注

无。
