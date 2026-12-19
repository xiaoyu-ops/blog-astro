---
title: "XPolicyLab"
titleEn: "First Notes on XPolicyLab"
description: "从 π0.5 的输入输出适配，看 XPolicyLab 怎样复用模型接入代码，连接仿真与真机。"
descriptionEn: "How XPolicyLab adapts π0.5 inputs and outputs and reuses policy integrations across simulation and real robots."
date: "2026-10-05"
category: "technical"
draft: false
tags:
  - 具身智能
  - XPolicyLab
  - VLA
  - 机器人部署
---

[XPolicyLab](https://arxiv.org/abs/2608.09892) 干的事其实很朴素：在机器人模型和执行环境之间加一层标准适配器，省得每次换模型或换环境都要把胶水代码重写一遍。

环境吐出相机画面、机器人状态和指令，模型吐出动作；XPolicyLab 约定好中间的公共格式，把**输入适配**和**输出适配**收拢进同一个模型适配器里，而读相机、跑仿真、发控制指令继续留在环境客户端一侧。

## 为什么需要拆成两端

拿让 π0.5 在仿真里抓杯子举例。仿真器给的相机键名、图像通道排布、关节顺序，跟 π0.5 训练时吃的格式多半对不上；模型预测出一串动作向量后，还得拆清楚哪几维给手臂、哪几维给夹爪再喂回仿真器。

平时自己写脚本，习惯把取观测、改格式、调模型、拆动作全塞在一个文件里。只有一对一的组合时无所谓，但只要想把同一个模型挪去真机，或者在同一个仿真里换 ACT 跑对比，两边的代码搅在一起，改一头就得动另一头。

XPolicyLab 的解法就是把职责劈开：**环境客户端管环境接口，模型适配器管模型格式。** 客户端把环境观测转成公共格式发出去，适配器再按模型口味重新打包；动作回来时原路倒着拆一遍。[项目说明](https://github.com/XPolicyLab/XPolicyLab#-framework-overview)

![环境客户端读取观测并执行动作，同一个模型适配器处理输入和输出两侧的转换](./images/2026-10-05-xpolicylab-adapter/adapter-flow-sketch-v2.png)

*图 1：适配器所在的位置。输入与输出转换都归模型适配器管，动作预测仍由原模型完成。*

## 看一眼 π0.5 的具体适配代码

在 [`policy/Pi_05/model.py`](https://github.com/XPolicyLab/XPolicyLab/blob/main/policy/Pi_05/model.py) 里，输入和输出两头都在一起：收到观测后，`update_obs()` 调 `encode_obs()`，把公共格式里的头部相机 `cam_head` 映射到模型认的 `cam_high`、调好数组维度顺序，把关节和夹爪状态拼成 `state`，塞进 `prompt`，最后交给 π0.5 自己的 `infer()` 推理。

状态拼接和动作拆分抽成了公共工具 [`utils/process_data.py`](https://github.com/XPolicyLab/XPolicyLab/blob/main/utils/process_data.py)。举个 3 关节 + 1 夹爪的例子：输入侧把 `[0.1, 0.2, 0.3]` 和 `[0.8]` 拼成 `[0.1, 0.2, 0.3, 0.8]`；输出侧模型返回 `[0.15, 0.25, 0.35, 0.4]` 时，按配置把前三位拆给关节、最后一位拆给夹爪。双臂按左臂、左夹爪、右臂、右夹爪的顺序排。

![输入侧整理图片字段、拼接机器人状态并放入指令，输出侧按配置拆分关节与夹爪动作](./images/2026-10-05-xpolicylab-adapter/data-adaptation-sketch-v2.png)

*图 2：数据拆装示意（维数仅为举例，实际由机器人与模型配置决定）。*

遇到多步 action chunk，输出侧就逐步拆开交给客户端执行。不过这层适配解决的是“字段和形状对得上”，单位、关节正方向、位置控制还是速度控制这些物理语义，接入新本体时还是得自己核对一遍。

## 复用和进程隔离

模型和环境一多，收益才显出来：3 个模型接 3 个环境，点对点硬写是 9 套胶水代码，走公共接口就变成 3 个适配器 + 3 个客户端（论文里写的 `O(NM) → O(N+M)`）。统一接口顺便把更新观测、拿动作、批量推理和重置回合的操作全定死了，不用每个模型单独维护一套评测脚本。[论文接口设计](https://arxiv.org/html/2608.09892v3#S3)

![分别对接需要连接每组模型与环境，统一接口后每个模型和环境各自接入公共观测与动作格式](./images/2026-10-05-xpolicylab-adapter/integration-comparison-sketch-v2.png)

*图 3：点对点对接与公共接口的拓扑对比。*

另一个很实用的设计是**进程隔离**：VLA 权重和仿真器经常依赖冲突，XPolicyLab 直接让模型服务和环境客户端跑在各自独立的进程甚至不同机器上，通过网络传观测和动作——GPU 服务器跑模型，机器人旁边跑客户端，互不污染环境。

说白了，这有点像大模型圈里的 [LiteLLM](https://docs.litellm.ai/docs/)：适配器模式本身不是什么新发明，但围绕机器人观测、动作、回合状态定出一套大家能共用的契约，再配上依赖隔离和现成模型适配器，确实能把做评测和真机部署时最烦人的脏活省下来。

## 参考资料

- [XPolicyLab 论文](https://arxiv.org/abs/2608.09892)
- [XPolicyLab 项目与框架说明](https://github.com/XPolicyLab/XPolicyLab)
- [π0.5 模型适配器](https://github.com/XPolicyLab/XPolicyLab/blob/main/policy/Pi_05/model.py)
- [状态拼接与动作拆分工具](https://github.com/XPolicyLab/XPolicyLab/blob/main/utils/process_data.py)
- [LiteLLM 官方文档](https://docs.litellm.ai/docs/)
