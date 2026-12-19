---
title: "LingBot-VLA 2.0 初读"
titleEn: "First Notes on LingBot-VLA 2.0"
description: "结合论文与官方源码，梳理 LingBot-VLA 2.0 的数据清洗、55 维动作空间、稀疏 MoE、流匹配与双查询时空蒸馏。"
descriptionEn: "Reading LingBot-VLA 2.0 through data alignment, its 55-dimensional action space, sparse MoE, flow matching, and future-aware distillation."
date: "2026-09-22"
category: "technical"
draft: false
tags:
  - 具身智能
  - VLA
  - LingBot-VLA
  - MoE
  - 论文阅读
---

读完 π0.5 后，顺着这条线看了 [LingBot-VLA 2.0](https://github.com/Robbyant/lingbot-vla-v2/blob/main/assets/LingBot_VLA_2_0.pdf)（*From Foundation to Application: Improving VLA Models in Practice*），并对照翻了官方仓库的 V2 模型实现。

和很多主打新范式的论文不同，这篇非常偏“把 VLA 真正落到复杂本体和长程任务上”：重度清洗 9 万小时机器人数据、把头/腰/底盘/灵巧手全塞进 55 维统一动作空间、把 Action Expert 的 FFN 换成无辅助损失的稀疏 MoE，再加上用深度和视频教师做的未来时空蒸馏。

![LingBot-VLA 2.0 的统一动作表示、理解专家、MoE 动作专家与双查询蒸馏](./images/2026-09-22-lingbot-vla2-reading-notes/paper-framework.png)

*图 1：LingBot-VLA 2.0 整体架构（论文 Figure 1，第 2 页）。右侧蒸馏分支仅在训练阶段提供监督。*

## 数据清洗：9 万小时砍到 5 万小时

作者花了不少篇幅写数据清洗，从约 9 万小时机器人数据里筛掉近一半，最后留了约 5 万小时（覆盖 20 种本体配置）外加 1 万小时第一视角人类视频。[论文 §3.1.1](https://github.com/Robbyant/lingbot-vla-v2/blob/main/assets/LingBot_VLA_2_0.pdf#page=4)

清洗主要盯三件事：

1. **运动学突变**：对关节位置做三阶差分算 **jerk**（`Δ³qᵢ / Δt³`），同时算速度和加速度的 **Z-score**，任一项超该本体阈值就直接丢弃整条 episode；另外，如果整条轨迹里 95% 以上时间几乎静止不动，也整条丢掉。
2. **视频与状态对齐**：只看运动曲线查不出掉帧或时间错位。作者拿 URDF 和记录的关节角，配合相机标定把机器人投影回图像平面，人工抽检投影和画面里的真机是不是贴合。
3. **人类第一视角视频去相机运动**：人戴着头显转头时，就算手没动，画面里的手也在飘。对没有动作标签的视频，论文先用 SLAM 估相机内外参、用 MANO 估手部姿态，先转到世界坐标还原真实手轨迹，训练时再把整段未来轨迹统一变换到当前观察帧 `t` 的相机坐标系 `Cₜ` 下：

```text
p_τ^(Cₜ) = T_(Cₜ←W) · p_τ^W
```

关键在于 `t` 固定而 `τ` 取未来各时刻——整段未来轨迹都落在当前这一帧眼前，既消除了转头带来的假位移，又直接对应当前视觉输入。[论文 §3.1.2](https://github.com/Robbyant/lingbot-vla-v2/blob/main/assets/LingBot_VLA_2_0.pdf#page=6)

## 55 维统一动作空间与动作分布

为了把单臂、双臂、人形和灵巧手装进一套接口，论文把 state 和 action 都映射到一张 55 维固定表，缺的部位补零（padding）：[论文 §3.1.3](https://github.com/Robbyant/lingbot-vla-v2/blob/main/assets/LingBot_VLA_2_0.pdf#page=6)

![单臂、双臂、人类手部、人形机器人和灵巧手的统一动作表示](./images/2026-09-22-lingbot-vla2-reading-notes/paper-action-space.png)

*图 2：统一动作表示（论文 Figure 4，第 6 页）。*

| 字段 | 维数 | 说明 |
| --- | ---: | --- |
| Arm | 14 | 双臂关节位置，每侧最多 7 维 |
| EEF | 14 | 双侧末端位姿（3 维位置 + 4 维四元数） |
| Gripper | 2 | 双侧平行夹爪 |
| Hand | 12 | 双侧灵巧手（每侧 6 维） |
| Waist / Head / Move | 4 / 2 / 3 | 腰部、头部与移动底盘 |
| Reserved | 4 | 预留位 |
| **合计** | **55** | 固定长度表示 |

Padding 只是让张量形状统一，真正接新本体时，关节顺序、单位、坐标系和有效维掩码依然要逐项核对。

![各动作类别的时长组成、出现频率、总时长占比和平均时长](./images/2026-09-22-lingbot-vla2-reading-notes/paper-action-distribution.png)

*图 3：动作分布统计（论文 Figure 5，第 8 页；idle 片段已滤除）。*

看动作分布图也很有意思：`move`（移动物体）占子任务次数 46.21%、占总时长 58.2%；`transit`（空手移动/过渡）占次数 42.48%、总时长 22.1%；像 `fold` 这种精细动作次数只占 1.28%，但因为单次耗时长，总时长占到约 5.0%。这也说明做数据采样时不能只看次数，而且 `transit` 承担接近和撤离衔接，也不能图省事一刀切删掉。

## 动作专家：输入嵌入、分层注意力与稀疏 MoE

翻代码看了一下 V2 模型的输入路径（基于仓库提交 `951475ae` 的 [`modeling_lingbot_vla_v2.py`](https://github.com/Robbyant/lingbot-vla-v2/blob/951475ae1b1d87553e7dc47c97b53a3d695c0d13/lingbotvla/models/vla/lingbot_vla/modeling_lingbot_vla_v2.py#L472)）：

- 图像、语言和感知查询组成理解侧前缀（Understanding Expert）；
- `state`（`B × 55`）投影成 1 个 token，当前噪声动作块 `xₛ`（`B × H × 55`）逐时间步投影并与正弦时间嵌入拼接融合（`Linear → SiLU → Linear`），拼成 `B × (1 + H) × d` 的后缀送进 Action Expert；
- 两侧各自维护权重，但在每一层把 Q/K/V 拼到同一空间做联合注意力（前缀不看后缀、state 不看动作、动作块内部双向互看），而不是“VLM 压成一个向量再扔给下游”。

### 无辅助损失的稀疏 MoE

LingBot-VLA 2.0 把 Action Expert 每层的 Dense FFN 换成了 **1 个 Shared Expert + 多个 Routed Experts**（都是 SwiGLU MLP），每个 token 走共享专家外加 Top-K 个路由专家。[论文 §4.1](https://github.com/Robbyant/lingbot-vla-v2/blob/main/assets/LingBot_VLA_2_0.pdf#page=8)

<div class="paper-compact-figure">

![MoE 层中的共享专家、路由器和 Top-K 专家](./images/2026-09-22-lingbot-vla2-reading-notes/paper-moe-detail.png)

*图 4：Action Expert 里的 MoE 层（论文 Figure 1 局部）。*

</div>

路由写法沿用了 DeepSeek 风格的 **auxiliary-loss-free load balancing**：

```text
zⱼ = uᵀeⱼ
sⱼ = sigmoid(zⱼ)
R(u) = TopK(sⱼ + bⱼ)
gⱼ = sⱼ / Σₖ∈R(u) sₖ   (j ∈ R(u))
m(u) = E_shared(u) + λ · Σⱼ∈R(u) gⱼ Eⱼ(u)
```

巧的地方在负载均衡偏置 `bⱼ`：**只用来影响“谁挤进 Top-K”，不参与最后的加权 `gⱼ`**。哪个专家忙了就调低它的 `bⱼ`，闲了就调高，不用往主动作损失里硬塞负载均衡项。论文 Figure 7 在相同激活参数量下对比 Dense 和 MoE，MoE 的训练 loss 和验证动作误差都更低。

## 流匹配与前缀 KV Cache

Flow Matching 路径和 OpenPI 一样采用反向时间（`s = 1` 是噪声，`s = 0` 是真实动作）：

```text
训练：xₛ = (1 − s)A + sε，监督目标 velocity = ε − A
推理：Δs = −1 / N，从 x₁ = ε 迭代更新 xₛ₊Δs = xₛ + Δs · vθ(xₛ, s, c)
```

看清张量流向后，一次动作侧前向就很清楚：

| 阶段 | 形状 | 做了什么 |
| --- | --- | --- |
| 输入噪声动作块 + state | `B × H × 55`, `B × 55` | 嵌入并融入时间 `s`，拼成 `B × (1 + H) × d` |
| 多层联合 Attention + MoE | `B × (1 + H) × d` | 逐层读取理解侧前缀 KV Cache 并更新动作特征 |
| 截取动作位 + `action_out_proj` | `B × H × 55` | 丢掉 state 位置，读出当前速度场 `vθ` |
| 数值积分更新 | `B × H × 55` | 用 `Δs · vθ` 更新候选动作块 `xₛ`，进入下一轮 |

因为同一次动作块生成的多轮迭代里，图像和语言前缀完全不变，且前缀掩码不依赖动作后缀，[`sample_actions`](https://github.com/Robbyant/lingbot-vla-v2/blob/951475ae1b1d87553e7dc47c97b53a3d695c0d13/lingbotvla/models/vla/lingbot_vla/modeling_lingbot_vla_v2.py#L920) 会先算一遍理解侧前缀并把各层 KV 缓存下来，循环里只反复跑动作侧。

## 双查询时空蒸馏

<div class="paper-side-by-side">
<div>

除了直接训动作，论文在视觉和文字 token 后面加了两组可学习查询 `Qₜ`（当前）和 `Qₜ₊T`（`T` 对应动作块跨度，代表未来），让它们同时向两个教师模型对齐：

- **LingBot-Depth** 提供几何/深度表征（L1 损失）；
- **DINO-Video**（在 DINOv3 上加因果时间注意力）提供带运动线索的视频表征（平方 Frobenius 范数损失）。

</div>
<div class="paper-small-figure">

![当前和未来查询分别对齐深度教师与视频教师的目标](./images/2026-09-22-lingbot-vla2-reading-notes/paper-dual-query.png)

*图 5：Dual-Query 蒸馏分支（论文 Figure 1 右侧）。*

</div>
</div>

```text
L_depth = E[ ‖P_d(Qₜ) − Dₜ‖₁ + ‖P_d(Qₜ₊T) − Dₜ₊T‖₁ ]
L_video = E[ ‖P_v(Qₜ) − Zₜ‖²_F + ‖P_v(Qₜ₊T) − Zₜ₊T‖²_F ]
```

训练时拿完整轨迹里的未来真实帧喂给教师造监督目标；部署时不需要真实未来帧，也不需要额外装深度相机，更不需要先渲染出一段未来视频——只是借这项辅助任务逼着 VLM 表征记住场景几何和动态变化。[论文 §4.2、§6.2](https://github.com/Robbyant/lingbot-vla-v2/blob/main/assets/LingBot_VLA_2_0.pdf#page=10)

## 评测口径里容易看岔的两个细节

1. **GM-100 只测了子集**：generalist 评测用的是 GM-100 里的 **9 个双臂任务**外加 **2 个长程移动操作任务**，看数字时别把名字里的 100 当成全量测完；另外 Table 3 测的是 DINO-Video 教师本身在 LARYBench 上的表征，不是机器人抓取成功率。
2. **Progress Score vs Success Rate**：论文给长程任务拆了分步进度分，比如 `Retrieve Keychain` 拆成“拉开抽屉 → 抓住钥匙扣 → 移到前方 → 放下”四步各 25 分。进度分高、完整成功率低，通常说明卡在最后的释放或阶段切换，比只看 0/1 成功率更容易定位短板。

## 读完的直观感受

LingBot-VLA 2.0 整体很务实：没有堆玄乎的概念，而是把工业界做跨本体 VLA 绕不开的三件事——数据清洗对齐、大动作空间 + 稀疏 MoE 扩容、隐式未来表征蒸馏——一套一套补齐了。至于 55 维 padding 下的跨本体正迁移到底有多少、MoE 在真机延迟上的实际开销划不划算，还是得落到具体本体和闭环失败回放里才能见分晓。

## 参考资料

- [LingBot-VLA 2.0 论文：From Foundation to Application](https://github.com/Robbyant/lingbot-vla-v2/blob/main/assets/LingBot_VLA_2_0.pdf)（配图均截自论文原图）
- [官方代码仓库](https://github.com/Robbyant/lingbot-vla-v2)（模型实现核对自提交 `951475ae`）
- 相关笔记：[ACT 原文阅读](/blog/2026-09-12-act-paper-reading-notes)、[π0.5 初读](/blog/2026-09-13-pi05-reading-notes)
