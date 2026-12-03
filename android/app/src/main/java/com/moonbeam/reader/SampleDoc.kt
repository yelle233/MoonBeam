package com.moonbeam.reader

object SampleDoc {
    const val TITLE = "Transformer 精读指南"
    const val CONTENT = """# Transformer 精读指南

> 欢迎使用 **MoonBeam（月光）**。阅读过程中选中任意术语或段落即可快速翻译、释义或记笔记，也可按 `Ctrl+L`（macOS 为 `⌘L`）打开右侧问答与笔记面板。

## 1. 为什么需要自注意力机制？

在传统的序列建模任务（如机器翻译）中，循环神经网络（RNN / LSTM）必须沿着时间步 ${'$'}t = 1, 2, \dots, n${'$'} 顺序计算隐状态 ${'$'}h_t = f(h_{t-1}, x_t)${'$'}。这种顺序依赖导致两个核心瓶颈：

1. **难以并行训练**：在计算第 ${'$'}t${'$'} 个词的表示之前，必须等待前面所有 ${'$'}t-1${'$'} 个位置计算完成，无法充分利用现代 GPU 的大规模并行矩阵运算。
2. **长距离依赖衰减**：当句子长度 ${'$'}n${'$'} 增大时，早期的语义信息需要经过 ${'$'}O(n)${'$'} 次非线性变换才能传递到句尾，容易出现梯度消失或信息遗忘。

Transformer 完全摒弃了循环与卷积结构，仅依赖**自注意力机制（Self-Attention）**在任意两个位置之间建立长度为 ${'$'}O(1)${'$'} 的直接连接。

## 2. 缩放点积注意力（Scaled Dot-Product Attention）

给定查询矩阵 ${'$'}Q \in \mathbb{R}^{n \times d_k}${'$'}、键矩阵 ${'$'}K \in \mathbb{R}^{n \times d_k}${'$'} 与值矩阵 ${'$'}V \in \mathbb{R}^{n \times d_v}${'$'}，注意力权重的标准定义如下：

${'$'}${'$'}
\text{Attention}(Q, K, V) = \text{softmax}\left(\frac{QK^\top}{\sqrt{d_k}}\right) V
${'$'}${'$'}

### 2.1 为什么要除以 ${'$'}\sqrt{d_k}${'$'}？

假设向量 ${'$'}q${'$'} 和 ${'$'}k${'$'} 的各个分量彼此独立，均值为 ${'$'}0${'$'}、方差为 ${'$'}1${'$'}，那么它们的点积 ${'$'}q \cdot k = \sum_{i=1}^{d_k} q_i k_i${'$'} 的均值为 ${'$'}0${'$'}，但方差会放大到 ${'$'}d_k${'$'}。当维度 ${'$'}d_k${'$'} 较大（例如 ${'$'}d_k = 64${'$'} 或 ${'$'}512${'$'}）时，点积的绝对值会变得很大，将 ${'$'}\text{softmax}${'$'} 函数推入梯度极小的饱和区域。

除以缩放因子 ${'$'}\sqrt{d_k}${'$'} 可以将方差重新归一化为 ${'$'}1${'$'}，保证训练初期梯度的稳定性。

## 3. 多头注意力（Multi-Head Attention）

单一注意力头往往只能在某一种语义或句法空间上做加权平均。为了同时捕捉不同位置、不同子空间的特征，Transformer 将输入投影到 ${'$'}h${'$'} 个独立的低维子空间：

${'$'}${'$'}
\text{MultiHead}(Q, K, V) = \text{Concat}(\text{head}_1, \dots, \text{head}_h) W^O
${'$'}${'$'}

其中第 ${'$'}i${'$'} 个头的计算方式为：

${'$'}${'$'}
\text{head}_i = \text{Attention}(QW_i^Q, KW_i^K, VW_i^V)
${'$'}${'$'}

## 4. 位置编码（Positional Encoding）

由于自注意力本身对输入集合具有**置换不变性（Permutation Invariance）**，模型无法自动分辨词序。原论文采用正弦和余弦函数构造绝对位置编码：

```python
import math

def positional_encoding(pos: int, i: int, d_model: int) -> float:
    angle_rate = 1 / math.pow(10000, (2 * (i // 2)) / d_model)
    return math.sin(pos * angle_rate) if i % 2 == 0 else math.cos(pos * angle_rate)
```

### 4.1 常用阅读操作

- **划词翻译与解释**：选中术语（如 `Permutation Invariance`）或整段文字，点击悬浮栏中的 **`[译]`** 或 **`[释]`**。
- **随读随记**：选中重点内容点击 **`[记]`** 保存高亮与批注，在右侧「笔记」面板点击任意条目即可定位回原文。
- **框选公式与图表识别**：在任意文档（PDF、Markdown、Word、TXT）中，按住 `Alt` / `⌥ + 鼠标拖拽` 或开启顶栏「框选识别」，框选公式、代码或示意图即可翻译或解析。
"""
}
