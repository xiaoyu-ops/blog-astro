---
title: "yu_agent"
titleEn: "yu_agent: Rebuilding the Core Pieces to Understand Agents"
description: "一个学习阶段的 Python Agent 框架：实现统一 LLM 接口、四类 Agent、工具与 MCP、分层记忆和 RAG，也记录尚未解决的路由与自修正问题。"
descriptionEn: "A learning-stage Python agent framework implementing a unified LLM interface, four agent types, tools and MCP, layered memory, and RAG—along with its unresolved routing and self-correction limits."
date: "2025-01-01"
order: 3
tags:
  - Python
  - Agent
  - RAG
  - MCP
  - Qdrant
  - Neo4j
tagsEn:
  - Python
  - Agent
  - RAG
  - MCP
  - Qdrant
  - Neo4j
---

## 为什么自己重写一套 Agent 框架

yu_agent 是我入门 Agent 阶段写的项目，框架设计参考了《Hello Agents》，顺手把 Memory、RAG、MCP 和多模型适配塞进了同一套 Python 代码里。

用现成框架搭 Demo 很快，但很多关键细节藏在黑盒里：发给模型的消息到底长什么样、工具返回值怎么回填、ReAct 什么时候该停、长期记忆怎么拼进下一轮 Prompt。自己手写一遍的目的不是替代 LangChain 或 LangGraph，而是把这些环节全部摊开，逐行看清楚。

目前仓库是 **0.1.3 / Alpha**，定位偏向学习和实验底座，还没按生产负载打磨过。

---

## 代码结构

![yu_agent 的 LLM、Agent、工具、协议、上下文与记忆模块](/images/architecture/yu-agent-arch.svg)

核心拆成五块：

- `AgentsLLM`：把多家 OpenAI-compatible API 收口到一个调用类；
- `Simple / ReAct / Reflection / PlanAndSolve`：四个独立的 Agent 类，由调用方按场景显式实例化；
- `ToolRegistry`：负责本地工具的注册、Schema 描述和执行；
- `MCPClient / MCPServer`：基于 FastMCP 接入或暴露外部工具；
- `MemoryManager + ContextBuilder`：管理工作、情景、语义记忆并按预算拼装上下文。

---

## 统一 LLM 接口

`AgentsLLM` 基于 OpenAI Python SDK，支持 OpenAI、DeepSeek、Qwen、ModelScope、Kimi、智谱、Ollama、vLLM 等接口。初始化时依次按环境变量、Key 格式特征、`base_url` 域名/本地端口和 `auto` 默认项推断 provider：

```python
llm = AgentsLLM(
    model="deepseek-chat",
    provider="deepseek",
)
```

这层封装省掉了切模型时反复改鉴权和 Base URL 的样板代码，但目前还比较朴素：provider 在创建实例时就定死了，没有运行期按任务复杂度动态切换，也没做 429/超时的自动容灾链。实际用的时候直接显式传 `provider` 最稳。

---

## 四类 Agent 控制流

### SimpleAgent

最短路径，整理消息后直接调模型，适合普通问答和测通 LLM 配置。

### ReActAgent

走经典的 `Thought → Action → Observation` 文本循环：模型按 Prompt 里的工具说明输出 `tool_name[input]`，框架执行后把 Observation 拼回历史，默认 `max_steps=5` 兜底。

```text
Question
   ↓
Thought + Action
   ├─ Finish[...] → return
   └─ tool[input] → execute → Observation → next step
```

好处是每一步全透明，缺点也很直观：输出全靠文本解析，模型格式稍微飘一点就断；如果模型陷入重复调同一个工具的死循环，目前只能等 `max_steps` 硬停，还没做状态哈希去重。

### ReflectionAgent

先出初稿，再让模型自我批评并改写，直到达到迭代上限或反馈里出现“无需改进”。这套 LLM-as-Critic 循环能把“生成—审查—修订”跑通，但只靠模型自评，可靠性远不如带单测或 Schema 校验的闭环。

### PlanAndSolveAgent

Planner 先输出步骤列表，代码用 `ast.literal_eval` 解析，Executor 再顺序执行并把前序结果传给下一步。写完很快发现，让模型按固定文本块输出 Python 列表太脆弱，换成结构化输出 + Pydantic 校验会比堆正则靠谱得多。

---

## 工具与 MCP

本地工具通过 `ToolRegistry` 统一管理，自带计算器、搜索、终端、笔记、记忆和 RAG 几个示例。

协议层接了 FastMCP：

- `MCPClient` 支持内存、子进程脚本和 HTTP / SSE 连接；
- `MCPServer` 负责暴露 tool、resource 和 prompt；
- 远端 MCP 工具会展开成框架内部的普通工具，直接给 ReAct 或 SimpleAgent 调用。

仓库里还留了一个 Selenium MCP 示例，用来跑通“外部工具发现 → 参数调用 → 结果回填”的链路（仅作协议验证，还没做浏览器权限隔离和故障恢复）。

---

## 分层记忆与上下文组装

`MemoryManager` 默认维护三类记忆，外加一个可选的感知记忆：

| 类型 | 职责 | 存储方式 |
| --- | --- | --- |
| Working | 当前任务短期上下文，受容量和 token 上限控制 | 内存 |
| Episodic | 带时间、会话和事件属性的经历 | SQLite + Qdrant 索引 |
| Semantic | 概念、规则和可复用知识 | 文档存储、向量与图关系 |
| Perceptual（可选） | 外部观察或感知片段 | 可替换后端 |

工作记忆默认容量 10 条、预算 2,000 token、TTL 120 分钟，重要条目会沉淀到情景记忆；语义记忆同时接了 Qdrant 向量检索和 Neo4j 图关系。

检索结果由 `ContextBuilder` 过滤低相关度，再结合相关性、时效性和 MMR 去重，压进 token 预算后拼进 Prompt。用下来还留着两个毛病：一是 `MemoryManager.retrieve_memories()` 汇总后主要按 importance 排序，容易盖掉底层算好的相似度；二是自动分类目前靠关键词启发式，只够演示用。

---

## 踩出来的经验

目前框架里的容错还停在基础层（Reflection 改写、把工具异常包成 Observation 让模型换路子、防御性解析和 `max_steps` 兜底）；捕获 `Pydantic ValidationError` 后把字段报错喂回模型自动修复的结构化自愈还没落地。

虽然只是个 0.1.3 的练手框架，但它把几个坑提前暴露给我了：

- 兼容 OpenAI API 不代表有了可靠路由；
- `max_steps` 只能打断死循环，不能识别死循环；
- 接上 Qdrant 和 Neo4j 很容易，把两路检索分数真正融对才难；
- 文本格式约定适合学原理，落到真实应用里还是得上结构化协议和可观测状态。

这些教训后来直接用在了 JunkFilter 的 ReAct、SSE 和工具调用实现上。

---

## 项目地址

- [GitHub：xiaoyu-ops/yu_agent](https://github.com/xiaoyu-ops/yu_agent)
