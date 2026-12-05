# 插件开发

插件由 `manifest.json`、`main.js` 与可选的 `styles.css` 组成，打包为 `.zip` 即可分发。

:::cards
- **最小权限** | 只能调用已声明的能力
- **密钥隔离** | 无法读取 API Key，AI 请求由宿主代理
- **免跨域请求** | 网络请求经宿主转发
- **HTML 净化** | 插件输出的 HTML 自动过滤脚本
:::

## 目录结构

```text
my-plugin/
├── manifest.json   # 元数据与权限
├── main.js         # 入口脚本
└── styles.css      # 可选样式
```

## manifest.json

```json
{
  "id": "my-vocab-helper",
  "name": "生词速查",
  "version": "1.0.0",
  "description": "划词生成释义与例句卡片",
  "author": "your-github-id",
  "minAppVersion": "1.0.4",
  "isDesktopOnly": false,
  "main": "main.js",
  "styles": "styles.css",
  "permissions": ["ui:popover", "ui:styles", "ai:chat"]
}
```

| 字段 | 必填 | 说明 |
| :--- | :---: | :--- |
| `id` | 是 | 唯一标识，2–63 位小写字母、数字、`.` `_` `-` |
| `name` | 是 | 显示名称 |
| `version` | 是 | 语义化版本 |
| `description` | 是 | 简短描述 |
| `author` | 是 | 作者或 GitHub 用户名 |
| `permissions` | 是 | 权限数组 |
| `minAppVersion` | 否 | 最低兼容版本 |
| `isDesktopOnly` | 否 | 仅桌面端可用 |
| `main` | 否 | 入口路径，默认 `main.js` |
| `styles` | 否 | 样式文件路径 |
| `homepage` | 否 | 主页或仓库地址 |

## 权限

| 权限 | 能力 |
| :--- | :--- |
| `ui:popover` | 划词与框选浮窗按钮 |
| `ui:panel` | 右侧栏或设置面板 |
| `ui:styles` | 注入 `styles.css` |
| `ui:commands` | 注册命令 |
| `markdown:transform` | Markdown 预处理、代码块渲染、HTML 后处理 |
| `notes:export` | 自定义笔记导出格式 |
| `network:fetch` | 宿主代理网络请求 |
| `ai:chat` | 宿主代理模型补全 |

## API

`main.js` 导出 `onload(ctx)` 与可选的 `onunload()`。

### 扩展点

| 方法 | 权限 | 参数 |
| :--- | :--- | :--- |
| `ctx.registerPopoverAction(def)` | `ui:popover` | `id` `label` `badge` `when` `onTrigger` |
| `ctx.registerPanel(def)` | `ui:panel` | `id` `title` `placement` `render` |
| `ctx.registerMarkdownPreprocessor(fn)` | `markdown:transform` | `(markdown) => string` |
| `ctx.registerCodeBlockRenderer(def)` | `markdown:transform` | `lang` `render` |
| `ctx.registerHtmlPostprocessor(fn)` | `markdown:transform` | `(html) => string` |
| `ctx.registerNoteExporter(def)` | `notes:export` | `id` `label` `extension` `format` |
| `ctx.registerCommand(def)` | `ui:commands` | `id` `title` `run` |

`onTrigger(input)` 接收 `{ kind, quote, docId, docTitle, surroundingText }`，返回字符串或 `{ title, markdown }`。`render(container, host)` 中的 `host` 提供 `getActiveDoc()`、`getNotes()`、`showToast(msg)`。

### 宿主能力

| 方法 | 权限 | 返回 |
| :--- | :--- | :--- |
| `ctx.storage.get()` / `ctx.storage.set(data)` | — | 插件私有配置 |
| `ctx.http.fetch(url, init)` | `network:fetch` | `{ ok, status, body, error }` |
| `ctx.ai.complete(prompt, options)` | `ai:chat` | `{ ok, text, error }` |
| `ctx.ui.showToast(msg)` | — | 轻提示 |
| `ctx.utils.escapeHtml(text)` | — | 转义后的字符串 |

`ctx.ai.complete` 的 `options` 支持 `systemPrompt` 与 `useFastModel`。

### 主题变量

- **背景**：`--bg-app` `--bg-paper` `--bg-elevated` `--bg-muted` `--bg-hover`
- **文字**：`--text-primary` `--text-secondary` `--text-muted`
- **强调与边框**：`--accent` `--accent-soft` `--accent-ring` `--accent-text` `--border-subtle` `--border-strong` `--danger`

## 示例

```js
module.exports = {
  onload(ctx) {
    ctx.registerPopoverAction({
      id: 'lookup',
      label: '速查',
      badge: '查',
      when: (input) => input.kind === 'text' && input.quote.length <= 80,
      async onTrigger(input) {
        const res = await ctx.ai.complete(
          `请给出「${input.quote}」的中文释义、常见搭配及 1 个双语例句。`,
          { useFastModel: true }
        )
        return res.ok
          ? { title: '生词卡片', markdown: res.text || '' }
          : { title: '查询失败', markdown: res.error || '请检查模型设置' }
      }
    })
  }
}
```

完整示例见 [reading-companion-plugin](https://github.com/yelle233/MoonBeam/tree/main/examples/reading-companion-plugin)。

## 为插件添加设置界面

在支持插件设置面板的桌面版中，有设置面板的插件会在「设置 → 插件」的对应条目中显示「设置」按钮。展开后，用户可以修改插件自己的参数。

1. 在 `manifest.json` 的 `permissions` 中加入 `ui:panel`。下面的生词速查示例仍需要 `ui:popover` 和 `ai:chat`。
2. 在 `onload(ctx)` 中调用 `ctx.registerPanel()`，将 `placement` 设为 `settings`。在 `render(container, host)` 中把表单控件插入 `container`。
3. 用 `ctx.storage.get()` 读取当前插件的配置，用 `ctx.storage.set(data)` 保存整份配置。修改单个字段时，合并原配置，以保留其他字段。

下面的 `main.js` 为生词速查插件增加「使用快速模型」选项。首次使用时默认开启，保存后下一次速查会使用新的设置。

```js
module.exports = {
  async onload(ctx) {
    let config = await ctx.storage.get()

    ctx.registerPanel({
      id: 'lookup-settings',
      title: '速查设置',
      placement: 'settings',
      render(container, host) {
        const checkbox = document.createElement('input')
        checkbox.type = 'checkbox'
        checkbox.checked = config.useFastModel !== false
        const label = document.createElement('label')
        label.append(checkbox, ' 使用快速模型')

        const save = document.createElement('button')
        save.type = 'button'
        save.className = 'btn-secondary btn-sm'
        save.textContent = '保存插件设置'

        const saveConfig = async () => {
          save.disabled = true
          checkbox.disabled = true
          const nextConfig = { ...config, useFastModel: checkbox.checked }
          try {
            await ctx.storage.set(nextConfig)
            config = nextConfig
            host.showToast('已保存插件设置')
          } catch {
            host.showToast('保存失败，请重试')
          } finally {
            save.disabled = false
            checkbox.disabled = false
          }
        }

        save.addEventListener('click', saveConfig)
        container.append(label, ' ', save)
        return () => save.removeEventListener('click', saveConfig)
      }
    })

    ctx.registerPopoverAction({
      id: 'lookup',
      label: '速查',
      when: (input) => input.kind === 'text' && input.quote.length <= 80,
      async onTrigger(input) {
        const result = await ctx.ai.complete(
          `请解释「${input.quote}」，并给出一条例句。`,
          { useFastModel: config.useFastModel !== false }
        )
        return result.ok ? result.text || '' : result.error || '请检查模型设置'
      }
    })
  }
}
```

`render` 可以返回清理函数。面板收起或设置窗口关闭时，宿主会调用它，便于移除监听器或取消定时器。

安装并启用插件后，打开它的「设置」，取消勾选「使用快速模型」并保存。重启 MoonBeam 后再次打开同一面板，确认选项仍为关闭。也可以参考已接入设置面板的 [月光伴读增强示例](https://github.com/yelle233/MoonBeam/tree/dev/examples/reading-companion-plugin)。

## 安装调试

:::steps
- **打包** | 将 `manifest.json`、`main.js`、`styles.css` 压缩为 `.zip`
- **安装** | 「设置 → 插件市场 → 本地安装」选择压缩包
- **启用** | 打开插件开关，点击 **保存** 生效
:::

## 发布到插件市场

索引仓库：[MoonBeam-Plugins](https://github.com/yelle233/MoonBeam-Plugins)，无需向主仓库提交代码。

:::steps
- **发布仓库** | 推送到公开 GitHub 仓库，推荐在 Releases 附带 `.zip`
- **直装自测** | 「社区市场」输入 `owner/repo`，点击 **仓库安装**
- **提交收录** | 点击 **提交插件**，填写仓库地址
- **自动上架** | 校验通过后自动发起 PR，合并后每 6 小时同步版本与下载地址
:::
