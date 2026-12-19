---
title: "JunkFilter"
titleEn: "JunkFilter: Letting an Agent Read the RSS Backlog First"
description: "一个由 Go、Python、Redis Stream 和 PostgreSQL 组成的个人信息过滤系统：抓取 RSS，去重并评估内容，再通过网页和 Telegram 交互。"
descriptionEn: "A personal information-filtering system built with Go, Python, Redis Streams, and PostgreSQL for RSS ingestion, deduplication, LLM evaluation, and web or Telegram interaction."
date: "2025-03-01"
order: 4
tags:
  - Go
  - Python
  - LangGraph
  - Redis Stream
  - Agent
tagsEn:
  - Go
  - Python
  - LangGraph
  - Redis Streams
  - Agent
---

## 为什么做这个项目

RSS 订阅源越加越多以后，每天堆几百篇文章，光扫标题容易漏好东西，全点开又看不过来。

JunkFilter 想解决的就是这个痛点：**先把订阅内容稳定抓回来，再让模型按“新颖度、深度和个人偏好”过第一轮筛子。** 最后到我手里的，是已经去重、出好摘要、分完级的一批候选文章。

整套东西从抓取、队列、落库、模型评估，到网页阅读器、Telegram Bot 和 MCP 接口都串了起来，自己日常也在用。

---

## 系统架构

![JunkFilter 系统架构：RSS 采集、内容评估和用户交互三条链路](/images/architecture/junkfilter-arch.svg)

整套系统拆成三条独立链路：

1. **采集链路**：Go 服务定时抓 RSS，入队前先做正文清洗和多级去重。
2. **评估链路**：Python Consumer 从 Redis Stream 消费文章，跑 LangGraph 状态机调模型打分摘要，写进 PostgreSQL。
3. **交互链路**：网页端和 Telegram Bot 通过 ReAct Agent 查文章、管订阅、改偏好，高分文章主动推送。

抓取很快、调模型很慢，中间塞一层 Redis Stream 做缓冲和重投，模型偶尔抖动或超时也不会卡住采集。

### 为什么用 Go + Python

Go 写并发抓取和 HTTP API 顺手，Python 写 LangGraph 和 Agent 生态现成，各干各擅长的事。个人自部署规模下，Redis Stream 已经自带消费者组和 pending 恢复，没必要上 Kafka。

---

## 抓取与多级去重

采集端默认跑 **20 个并发 worker、每 30 分钟调度一次**，不同订阅源可以单独配抓取间隔。文章进评估队列前，先过几道便宜的本地过滤：

- 过滤只有预告或字数过短的条目；
- 来源级作者白名单 / 黑名单；
- URL 与内容哈希去重；
- 截断超长正文，防止把模型上下文打爆；
- PostgreSQL 唯一约束做最后兜底。

去重按代价从低到高叠了三层：

| 层级 | 作用 | 边界 |
| --- | --- | --- |
| Bloom Filter | 进程内快速判重 | 有假阳性，不能直接丢文章 |
| Redis | 对 Bloom 命中的条目做精确确认（7 天 TTL） | 多一次网络开销 |
| PostgreSQL UNIQUE | 处理写入并发竞态，保证最终唯一 | 只做落库防线 |

Bloom Filter 命中后会再查一次 Redis，两边都确认存在才算重复，避免假阳性把新文章误吞掉。

---

## 评估状态机

模型每篇要返回新颖度、深度、处理决策、摘要、理由和关键概念。实际调第三方兼容接口时，返回的 JSON 经常不老实——有时包着 Markdown 代码块，有时正文塞在推理字段里，偶尔干脆中途断流。

所以我把单次评估写成了一个小 LangGraph 状态机：

```text
读取文章
   ↓
注入全局或来源级偏好
   ↓
调用模型并收集完整输出
   ↓
解析、校验结构化字段
   ├── 成功 → 写入 evaluation
   └── 失败 → 有限次数重试 → 标记失败状态
```

Consumer 用 Redis Stream 消费者组，必须等评估和落库都成功才 ACK；中途挂掉的消息留在 pending list，重启继续消费。数据库里的 `eval_attempts` 用来卡住重试次数，防止坏数据一直占队列。

### 动态偏好

不想看营销稿或者最近更关注系统设计时，直接在对话里告诉 Agent，它会把偏好写进 PostgreSQL 的 JSONB 字段，Consumer 下次评估前自动拼进系统提示词。来源级偏好覆盖全局偏好，数组字段去重追加，分数阈值直接覆写——对频繁变化的阅读口味来说，比折腾微调轻便得多。

---

## Agent 交互与前端流式输出

交互侧围绕 OpenAI Function Calling 写了一个受控 ReAct 循环，覆盖五类工具：按条件查文章、看评估管道状态、增删 RSS 源、更新阅读偏好。

前端用 `fetch + ReadableStream` 消费 SSE，而不是 `EventSource`，因为对话接口需要通过 POST body 传消息历史和模型配置。流里除了正文片段，还会把工具名、入参和返回结果一起推出来，前端可以直接展开看 Agent 每一步干了什么。

---

## Telegram Bot 踩坑：asyncio 跨 loop

Bot 走长轮询，省去了公网 webhook 配置。开发时碰到一个很经典的坑：asyncpg 连接池在一个 event loop 里初始化，结果 `python-telegram-bot` 启动后跑在另一个 event loop 里，一查库就报连接冲突。

后来把连接池初始化挪进 PTB 的 `post_init` 回调，关闭逻辑放进 `post_shutdown`，保证整个生命周期都在同一个 loop 里；同时给每个用户加了独立队列，同用户多条消息串行处理、不同用户互不阻塞。踩完这次坑之后记牢了一件事：**asyncio 里的连接池和 socket 是绑死 event loop 的，跨 loop 共享跟普通线程并发完全不是一回事。**

---

## 界面预览

### 首页：统一搜索入口

![JunkFilter 首页，包含搜索框和功能入口](/images/junkfilter-home.png)

### 时间线：查看评估进度和结果

![JunkFilter 时间线，展示文章状态与评分](/images/junkfilter-timeline.png)

### 阅读器：在同一页面读摘要与正文

![JunkFilter 阅读视图](/images/junkfilter-reader.png)

### Agent：自然语言查询与工具调用

![JunkFilter Agent 页面](/images/junkfilter-agent.png)

### 配置中心：订阅源、模型与推送设置

![JunkFilter 配置中心](/images/junkfilter-config.png)

### 移动端通知

![JunkFilter Telegram 推送通知](/images/junkfilter-mobile.png)

---

## 还没做的部分

目前定位还是个人阅读工作台：

- 吞吐瓶颈主要在模型推理侧，Consumer 暂时按单消费者稳跑优先；
- 对话历史存在进程内存里，Bot 重启会清掉；
- 桌面端 Tauri 只是顺手包的壳，日常还是直接开网页版。

后面如果要继续迭代，优先级会放在多消费者并发、任务监控和多用户隔离上，而不是继续堆工具数量。

---

## 项目地址

- [GitHub：xiaoyu-ops/Junk-Filter](https://github.com/xiaoyu-ops/Junk-Filter)
