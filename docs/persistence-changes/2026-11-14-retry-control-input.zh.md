---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-14-retry-control-input

[English](2026-11-14-retry-control-input.md) | 中文

## 概述

新增 retry 消息来源，用于在回合失败后继续会话时写入的空用户消息；普通用户消息仍保留浏览器提示词关联及可选的主机校验时区。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-14-retry-control-input
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-13-skill-catalog-incomplete"
    after: "56a7a828000469faf33d002b3d552b7fce0c0eddad70bd0c596e9e25387e1d1b"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-13-skill-catalog-incomplete"
    after: "3200b6a29f7cfb11384ae9c11ace7a98d04bc17218771e4ce67e0b862cb19d3d"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-13-skill-catalog-incomplete"
    after: "f08944b0267c5864702ddacc7118db380a7fcfb0aeba6102e107674dabb36870"
    decision: same-version
  - root: "event:testy/model-request"
    previous: "2026-11-13-skill-catalog-incomplete"
    after: "a7ccb9e59f8999cff6391d06481404b9ce3d96886ac8f0d90fedc622e43f20a6"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-13-skill-catalog-incomplete"
    after: "d8c67d0407d8076fe72e510daacad6b9b91c062e85a7905b8e673210cc306c69"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

retry 来源是现有空用户消息表示上由生产者持有的归属元数据，并声明为仅归属的来源类型。代理循环、模型历史推导和提示词处理均不变。旧版读取方会保留未知的来源类型并按普通用户消息处理，可能显示一行空的上下文；新版读取方保留历史上的普通消息，仅在聊天中隐藏空的 retry 消息。现有事件判别符和会话格式版本均不变，也没有引入新的必需事件，因此所有受影响的根都属于同版本变更。

<a id="verification"></a>
## 验证

session-controller 测试套件覆盖带 retry 来源的继续路径。本记录写入之后运行了持久化目录生成器和持久化变更检查，所有受影响的根均与记录的摘要一致。

<a id="dev-note"></a>
## 开发备注

无。
