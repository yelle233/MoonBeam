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
  "minAppVersion": "1.0.5",
  "categories": ["functionality", "productivity"],
  "platforms": ["windows", "macos", "linux"],
  "cover": "cover.webp",
  "main": "main.js",
  "styles": "styles.css",
  "permissions": ["ui:popover", "ui:styles", "ai:chat"]
}
```

用途可多选。使用 `functionality`（功能拓展）、`appearance`（外观样式）、`entertainment`（休闲娱乐）或 `productivity`（效率提升）。平台填写已适配的 `windows`、`macos`、`linux`，以及预留的 `android`。Android 客户端仍在开发中。

`cover` 可省略。若填写，请在插件包中附上路径对应的 PNG、JPEG 或 WebP 图片，每张不超过 512 KiB。市场索引还可用 `coverUrl` 链接到 GitHub Raw 或 jsDelivr 的公开封面。推荐 16:9 构图，把主题放在中央，便于在卡片和详情中裁切。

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

1. 将 `manifest.json`、`main.js` 和用到的样式、封面一起打包为 `.zip`。
2. 打开 MoonBeam 桌面端的「设置 → 插件」，点击文件夹图标「本地安装 ZIP 插件」，选择压缩包。
3. 启用插件。若插件注册了 `placement: 'settings'` 面板，点击条目上的设置图标会打开独立弹窗。

---

## 第四步：测试 GitHub 直装并提交至社区插件市场

社区插件采用「开发者独立仓库 + 中央索引聚合（[MoonBeam-Plugins](https://github.com/yelle233/MoonBeam-Plugins)）」模式，**无需向 MoonBeam 主仓库提交代码或 PR**：

1. 将插件源码托管至公开的 GitHub 仓库（仓库根目录包含 `manifest.json` 与入口文件 `main.js`，可选 `styles.css`）：
   - **推荐**：在 GitHub Releases 上传包含上述文件的 `.zip` 压缩包，客户端与索引脚本将优先拉取 Release `.zip` 进行整包安装；
   - 未发布 Release 时，客户端与索引同步脚本也会自动读取仓库默认分支的 `manifest.json` / `main.js` / `styles.css`。
2. **免审直装自测**：打开 MoonBeam → 「设置 → 插件市场 → 社区市场」，在顶部输入框粘贴你的 `owner/repo` 或完整 GitHub 仓库链接，点击 **「仓库安装」** 即可直接从仓库安装测试。
3. **提交收录至社区市场**：
   - 在 MoonBeam 「社区市场」点击 **「提交插件」**，或直接打开 [MoonBeam-Plugins 提交表单](https://github.com/yelle233/MoonBeam-Plugins/issues/new?template=submit-plugin.yml)；
   - 填写 `owner/repo`，在插件清单中声明用途、平台和可选封面；
   - GitHub Actions 会自动拉取你仓库中的 `manifest.json` 与入口脚本进行校验，生成收录 PR；
   - 合并后，索引工作流每 6 小时自动同步各插件的版本号、Release `.zip` 链接与 Star 数至 `registry.json`（客户端内置 jsDelivr CDN 回退），所有用户即可在应用内一键搜索并安装你的插件。
