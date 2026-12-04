# MoonBeam（月光）官网与使用文档

本仓库为开源桌面阅读器 [MoonBeam（月光）](https://github.com/yelle233/MoonBeam) 的 GitHub Pages 官方文档与教程站点（访问地址：`https://yelle233.github.io/`）。

## 目录结构

- `index.html`：月光官网首页与核心功能总览
- `content/*.md`：各章节教程 Markdown 源文件
- `docs/*.html`：由构建脚本生成的静态文档页面（含左侧章节目录、右侧本页 TOC 与上下章翻页）
- `assets/`：全站样式（`site.css`）、交互脚本（`site.js`，含主题切换、全文检索与图片灯箱）、自动生成的检索索引（`search-index.json`）及界面截图
- `scripts/build.mjs`：零第三方依赖的 Node.js 静态文档构建脚本

## 更新文档与本地预览

修改 `content/*.md` 后，使用 Node.js 22+ 重新生成静态 HTML 与搜索索引：

```bash
node scripts/build.mjs
```

如需本地预览站点效果，可在仓库根目录启动任意静态文件服务器（例如 `python3 -m http.server 8080`），然后打开 `http://localhost:8080/`。
