# 插件开发

插件由 `manifest.json`、`main.js` 与可选的样式和封面组成，打包为 `.zip` 即可分发。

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
├── styles.css      # 可选样式
└── cover.webp      # 可选封面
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
  "categories": ["functionality", "productivity"],
  "platforms": ["windows", "macos", "linux"],
  "cover": "cover.webp",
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
| `categories` | 否 | 用途分类数组 |
| `platforms` | 否 | 已适配的平台数组 |
| `cover` | 否 | 插件包内封面图片相对路径 |
| `isDesktopOnly` | 否 | 旧版桌面兼容性标记。新插件使用 `platforms` |
| `main` | 否 | 入口路径，默认 `main.js` |
| `styles` | 否 | 样式文件路径 |
| `homepage` | 否 | 主页或仓库地址 |

## 市场分类与封面

插件市场可以组合筛选用途和平台。在 `manifest.json` 中使用 `categories` 和 `platforms` 声明，两个字段均可多选。

| 用途 | 标识 | 示例 |
| :--- | :--- | :--- |
| 功能拓展 | `functionality` | 增加阅读、标注或导出功能 |
| 外观样式 | `appearance` | 修改主题、配色或排版 |
| 休闲娱乐 | `entertainment` | 小游戏、阅读间隙放松 |
| 效率提升 | `productivity` | 提供快捷操作、批处理或自动化 |

| 平台 | 标识 |
| :--- | :--- |
| Windows | `windows` |
| macOS | `macos` |
| Linux | `linux` |
| Android（开发中） | `android` |

按插件的实际兼容范围填写平台。`android` 已预留为分类，客户端功能仍在开发中。旧索引中可识别的标签仍会参与筛选，平台信息缺失时显示「未标注平台」。

在 `cover` 中填写插件包内的相对路径，例如 `cover.webp`，同时把图片放入 ZIP 包。支持 PNG、JPEG、WebP，单张最大 512 KiB。推荐使用 16:9 图片，将主要内容放在中间。市场会从清单读取封面，也支持索引中的 `coverUrl`，可填写来自 GitHub Raw 或 jsDelivr 的公开 HTTPS 图片地址。没有有效图片时，客户端会使用对应分类的默认图标。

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

在支持插件设置面板的桌面版中，有设置面板的插件会在「设置 → 插件」的对应条目中显示设置图标。点击图标即可在独立弹窗中修改插件参数。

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

`render` 可以返回清理函数。设置弹窗关闭时，宿主会调用它，便于移除监听器或取消定时器。

安装并启用插件后，打开它的「设置」，取消勾选「使用快速模型」并保存。重启 MoonBeam 后再次打开同一面板，确认选项仍为关闭。也可以参考已接入设置面板的 [月光伴读增强示例](https://github.com/yelle233/MoonBeam/tree/dev/examples/reading-companion-plugin)。

## 安装调试

:::steps
- **打包** | 将 `manifest.json`、`main.js` 和使用的样式、封面一起压缩为 `.zip`
- **安装** | 「设置 → 插件」中点击文件夹图标「本地安装 ZIP 插件」，选择压缩包
- **启用** | 打开插件开关；如有设置面板，可点击条目上的设置图标
:::

## 发布到插件市场

索引仓库：[MoonBeam-Plugins](https://github.com/yelle233/MoonBeam-Plugins)，无需向主仓库提交代码。

社区插件可能存在稳定性或安全风险。即使经过官方审核，MoonBeam 也无法保证插件始终稳定运行或完全安全。安装前请查看来源和权限。

:::steps
- **发布仓库** | 推送到公开 GitHub 仓库，推荐在 Releases 附带 `.zip`
- **直装自测** | 在「社区插件市场」点击 GitHub 图标，输入 `owner/repo` 后点击「仓库安装」
- **提交收录** | 点击 **提交插件**，填写仓库地址
- **自动上架** | 校验通过后自动发起 PR，合并后每 6 小时同步版本与下载地址
:::
