# Omni

## 概述

Omni 是一个统一的 AI Agent 编排与治理平台（Agent Orchestration & Governance Platform）。

Omni 不依赖任何单一模型或 Agent 框架，而是通过统一的运行时架构，将不同厂商、不同能力的 Agent 纳入同一个平台进行管理、调度、治理与审计。

通过 Gateway、Scheduler、RBAC、Audit 和 Adapter Framework 等核心组件，Omni 可以实现多 Agent 的统一接入与协同工作。

---

## 支持的 Agent 类型

当前规划支持：

* OpenClaw
* Codex
* Claude Code
* Gemini CLI
* OpenHands
* 自定义 Agent

未来可通过 Adapter Framework 扩展更多 Agent 和工具生态。

---

## 核心目标

### 1. 统一 Agent 接入

通过标准化 Adapter 接口接入不同 Agent，无需修改核心系统。

### 2. 统一任务调度

通过 Scheduler 实现任务编排、队列管理、优先级控制和执行治理。

### 3. 统一权限控制

基于 RBAC（Role-Based Access Control）实现用户、Agent 和工具的细粒度权限管理。

### 4. 统一审计追踪

记录任务执行过程中的关键事件，包括：

* 用户请求
* Agent 调用
* Prompt
* Response
* 工具调用
* 文件修改
* 命令执行
* 权限判定

### 5. 统一运行时治理

对 Agent 的运行过程进行统一管理，包括：

* 生命周期管理
* 状态监控
* 资源限制
* 故障恢复
* 安全隔离

---

## 核心架构

```text
User / API / Web UI
          │
          ▼
+------------------+
|     Gateway      |
+------------------+
          │
          ▼
+------------------+
|       RBAC       |
+------------------+
          │
          ▼
+------------------+
|    Scheduler     |
+------------------+
          │
          ▼
+----------------------------------+
|          Adapter Layer           |
|----------------------------------|
| OpenClaw Adapter                 |
| Codex Adapter                    |
| Claude Adapter                   |
| Gemini Adapter                   |
| OpenHands Adapter                |
| Custom Agent Adapter             |
+----------------------------------+
          │
          ▼
+------------------+
|      Audit       |
+------------------+
          │
          ▼
 PostgreSQL / Redis / Logs
```

---

## 设计理念

Omni 并不是一个 Agent。

Omni 的定位是：

> Agent 的操作系统（Agent Operating System）

它负责管理 Agent，而不是替代 Agent。

任何符合 Adapter 标准的 Agent 都可以接入 Omni，并获得：

* 统一调度
* 统一权限
* 统一审计
* 统一治理
* 统一监控

从而构建一个可扩展、可治理、可审计的企业级 AI Agent 运行平台。