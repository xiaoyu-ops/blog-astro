---
title: "MMdedup"
titleEn: "MMdedup: Multimodal Deduplication Is More Than Similarity Search"
description: "一个面向文本、图像、音频及图文对的数据清洗研究项目，重点区分候选召回、重复关系判断与安全删除，并为实验结果保留可追溯证据。"
descriptionEn: "A research system for cleaning text, image, audio, and image-caption data, separating candidate retrieval, duplicate relation typing, and safe deletion with traceable experiment evidence."
date: "2025-06-01"
order: 1
tags:
  - Python
  - 多模态
  - 数据去重
  - 实验系统
  - 研究
tagsEn:
  - Python
  - Multimodal
  - Data Deduplication
  - Experiment Systems
  - Research
---

## 从“相似”重新理解去重

MMdedup 最早是一条覆盖文本、图像和音频的数据清洗流水线。做到后面发现，真正卡住效果的不是少接了几个编码器，而是问题本身以前定得太粗了：

> **相似不等于重复；候选召回、关系判断和删除权限必须分开。**

两段文本聊同一个主题、两张图拍同一个物体、两段音频是同一首歌的不同翻唱，全局相似度往往很高，但删掉就是误伤。反过来，裁剪图、海报嵌图、局部引用和同一录音的截取片段，全局分数不一定高，却实打实存在复制关系。

所以现在的 MMdedup 按“先召回、再判关系、最后保守删”三步走：先用低开销索引缩小候选对，再结合各模态的局部证据区分 `FULL / PARTIAL / DISTINCT`，只有证据够硬的样本才允许删除。

---

## 系统结构

![MMdedup 当前架构：整理、候选、关系验证与实验证据四个阶段](/images/architecture/mmdedup-arch.svg)

整条链路分四个阶段：

1. **Sorter**：识别文件类型、隔离损坏文件，为各模态生成 manifest；
2. **Candidate Retrieval**：用哈希、LSH 或向量检索把两两比对压到有限候选集；
3. **Relation Verification**：结合内容覆盖、局部几何和时间对齐判定重复关系；
4. **Evidence & Reporting**：把配置、逐样本预测、指标和运行环境一起落盘，方便回溯复核。

在单模态之外，Stage 4 把图像和描述作为一个训练单元处理，专门解决单模态去重在图文对上容易误删的问题。

---

## 三种模态的判定方式

### Text-v2：既看全文，也看方向性包含

文本先用文档级和段落级 MinHash-LSH 召回候选，再算精确哈希、Jaccard 和方向性 containment。方向很关键——短文完整出现在长文里，两个方向的覆盖率完全不一样。

```text
Document / Passage LSH
          ↓
   bounded candidates
          ↓
exact hash + Jaccard + directional containment
          ↓
FULL_DUPLICATE / CONTAINMENT / SEMANTIC_SIMILAR / DISTINCT
```

语义相似只用来找候选，不直接放行删除。在 peS2o 冻结关系集上的 10K / 100K 评测里，Text-v2 的 candidate recall 为 **1.0000**、Macro-F1 为 **0.9569**。

### Image I6：全图分数之外，再看局部覆盖

只靠 CLIP 全图向量，很难区分原图复制、裁剪截图、海报拼贴和语义相似。I6 先用 SSCD 召回候选，再在候选对上做 patch 对应，分别计算 query 与 reference 两个方向的覆盖率，并检查局部几何一致性。

双向覆盖能把“整图复制”和“局部复用”拆开：一张小图贴进海报里，小图侧几乎全覆盖，海报侧只占一小块，就标成 `PARTIAL`，不直接删海报。

在 DISC21 + COCO 2017 val 的固定关系安全集上，I6 的 Macro-F1 做到 **0.9317**；不过在 DISC21 100K 大库检索里 Recall@256 目前是 **0.8985**，大库召回还有继续提的空间。

### Audio A7：把录音身份和时间覆盖拆开

音频先统一采样率并分段，用 chroma / 频谱特征找候选，再用频谱地标确认是不是同一段录音，最后按时间覆盖率区分完整复制和局部剪辑。这样能避免把移调/变速后的同一录音和“同一首歌的另一场演奏”混在一起。`PARTIAL` 和证据不足的样本默认保留。

在 FMA Small 扩大关系集上，A7 的 candidate recall 为 **1.0000**、Macro-F1 为 **0.8636**，明显高于项目早期的单阶段流程，目前还在补 DISTINCT 泛化和新音频基线的统一对比。

---

## Stage 4：把图像和描述当作一个训练单元

图文数据集如果只按单模态各自去重，会碰上两个尴尬情况：

- 图不一样但配文高度模板化，按文本去重容易误删；
- 图和文单独看都没过阈值，但合在一起作为图文对已经高度重复。

Stage 4 同时编码图像和文本，保留 image、text、joint 三组信号，对比 image-only、text-only 和 naive union。在 CC3M 200K 候选池抽出的 **3,000 条分层标注**（其中 462 条为重复或近似重复）上，固定阈值结果如下：

| 方法 | Precision | Recall | F1 | 说明 |
| --- | ---: | ---: | ---: | --- |
| Image only | 0.218 | 0.701 | 0.333 | 图像阈值 0.85 |
| Text only | 0.280 | 0.277 | 0.279 | 文本阈值 0.95 |
| Naive union | 0.201 | 0.799 | 0.322 | 任一单模态命中即删，误删偏多 |
| Conservative Stage 4 | **0.726** | 0.431 | **0.541** | 图像和文本证据同时满足条件 |
| Joint（消融点） | 0.569 | **0.671** | **0.616** | 偏高召回的替代工作点 |

主线采用保守规则，优先压低误删并和下游训练划分保持同一口径；Joint 作为消融工作点单独保留。

---

## 实验可追溯性

做了一年多数据清洗实验，踩过最大的坑其实不是代码报错，而是把不同口径的实验结果混在一起：比如拿开发集当锁定测试集、拿去重 F1 提升直接推断下游训练一定涨点、或者缺权重的基线随手拿别的配置顶上。

后来给每次论文级实验都加了固定账本，自动落盘：

- experiment id、配置快照与代码 commit；
- 数据 revision、拆分清单与校验和；
- 硬件与隔离环境信息（文本、图像、音频分环境跑，避免 CUDA / PyTorch / TensorFlow / Java 依赖打架）；
- 逐样本预测和汇总指标。

正式跑数在实验室的 RTX 3090 上完成，Mac 端主要维护代码、配置和核心结果镜像。

---

## 当前状态与下一步

| 模块 | 已完成 | 待推进 |
| --- | --- | --- |
| Text-v2 | 冻结 peS2o 协议下优于旧流程及多组复现基线 | 扩展更多外部网页语料验证 |
| Image I6 | 局部关系判定和防误删明显改善 | 继续提高 DISC21 100K 大库召回 |
| Audio A7 | FMA Small 同协议下显著高于初版 | 补齐现代音频基线统一重算 |
| Stage 4 | 3,000 条标注上大幅压低 naive union 误删，已生成新训练清单 | 在新数据划分上重跑下游 LLaVA / VQAv2 评测 |

目前相关论文在投 **DCC** 和 **WWW**。对我来说，这个项目留下来的不只是几个模态的去重分数，更是一套把“跑通了”和“真证出来了”严格分开的实验习惯。

---

## 项目地址

- [GitHub：xiaoyu-ops/MMdedup](https://github.com/xiaoyu-ops/MMdedup)
