# 从零开发一个 MoonBeam 插件教程

本教程将带你从零初始化、在本地 MoonBeam 桌面端调试，并发布上架到 MoonBeam 社区插件市场。

完整可运行的源码可以参考仓库中的官方示例：[examples/reading-companion-plugin](../../examples/reading-companion-plugin/)。

---

## 第一步：创建插件目录与 `manifest.json`

新建目录 `my-vocab-helper/`，创建 `manifest.json`：

```json
{
  "id": "my-vocab-helper",
  "name": "英文生词速查助手",
  "version": "1.0.0",
  "description": "划词点击“速查”即可生成释义与例句卡片。",
  "author": "your-github-id",
  "minAppVersion": "1.0.4",
  "isDesktopOnly": false,
  "main": "main.js",
  "styles": "styles.css",
  "permissions": ["ui:popover", "ui:styles", "ai:chat"]
}
```

> 请仅声明实际使用的权限。如果插件不涉及桌面端原生能力，请保持 `isDesktopOnly: false`，以便四端（Windows / macOS / Linux / Android）用户都能安装。

---

## 第二步：编写 `main.js` 与 `styles.css`

在 `main.js` 中导出 `onload(ctx)`：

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
          `请给出术语「${input.quote}」的中文释义、常见搭配及 1 个双语例句。`,
          { useFastModel: true }
        )
        if (!res.ok) {
          return { title: '查询失败', markdown: res.error || '请检查模型设置' }
        }
        return { title: '生词卡片', markdown: res.text || '' }
      }
    })
  }
}
```

若需要自定义卡片或面板样式，可编写 `styles.css` 并引用 `--accent`、`--bg-paper` 等主题变量。

---

## 第三步：打包为 `.zip` 并在本地调试

1. 将插件文件夹中的 `manifest.json`、`main.js`（以及可选的 `styles.css`）打包为 `.zip` 压缩包；
2. 打开 MoonBeam 桌面端 → 进入「设置 → 插件市场」；
3. 点击右上角 **「本地安装」**，选择你的 `.zip` 插件压缩包；
4. 开启插件开关并点击 **「保存」** 后即会加载生效。

---

## 第四步：发布与提交至社区插件市场

1. 将插件源码托管至公开的 GitHub 仓库，并在 GitHub Release 或固定分支暴露以下静态文件直链（HTTPS）：
   - `manifest.json`
   - `main.js`
   - `styles.css`（若有）
2. 向 MoonBeam 仓库的 `docs/plugins/registry.json` 提交 Pull Request，在 `plugins` 数组追加你的插件索引条目：

```json
{
  "id": "my-vocab-helper",
  "name": "英文生词速查助手",
  "version": "1.0.0",
  "description": "划词点击“速查”即可生成释义与例句卡片。",
  "author": "your-github-id",
  "minAppVersion": "1.0.4",
  "isDesktopOnly": false,
  "permissions": ["ui:popover", "ui:styles", "ai:chat"],
  "homepage": "https://github.com/your-id/my-vocab-helper",
  "manifestUrl": "https://github.com/your-id/my-vocab-helper/releases/download/v1.0.0/manifest.json",
  "mainUrl": "https://github.com/your-id/my-vocab-helper/releases/download/v1.0.0/main.js",
  "stylesUrl": "https://github.com/your-id/my-vocab-helper/releases/download/v1.0.0/styles.css"
}
```

合入后，所有 MoonBeam 用户即可在应用内「插件市场」浏览、检索并一键安装你的插件。
