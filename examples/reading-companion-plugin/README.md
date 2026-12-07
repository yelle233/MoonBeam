# 月光伴读增强示例插件（Reading Companion Example）

该示例展示了 MoonBeam Plugin SDK v1 的全部核心扩展点：

1. **划词浮窗动作（`ui:popover`）** + **安全 AI 代理（`ai:chat`）**：选中正文点击「制卡」，通过宿主封装的 `ctx.ai.complete` 生成中英对照记忆卡（插件无法访问明文 API Key）。
2. **Markdown 语法扩展（`markdown:transform`）**：预处理 `:::companion` 容器块并注册 `flashcard` 自定义代码块渲染器。
3. **自定义面板（`ui:panel`）**：在右侧抽屉显示伴读统计，在「设置 → 插件 → 月光伴读增强示例 → 设置」中选择制卡时是否使用快速模型。
4. **笔记自定义导出（`notes:export`）**：支持一键导出适合 Anki 导入的 `.tsv` 文件。
5. **自定义主题样式（`ui:styles`）**：使用月光内置 CSS 变量适配浅色/深色模式与桌面/Android 端。
