# MoonBeam（月光）官网与文档站点

本分支（`page`）用于承载开源本地 AI 精读工作空间 [MoonBeam（月光）](https://github.com/yelle233/MoonBeam) 的官方网站与使用文档，部署地址为 **[https://moonbeamapp.app/](https://moonbeamapp.app/)**。

## 常用入口

| 入口 | 地址 |
| --- | --- |
| 官方网站 | https://moonbeamapp.app/ |
| 使用文档 | https://moonbeamapp.app/docs/index.html |
| 插件开发指南 | https://moonbeamapp.app/docs/plugins.html |
| 主程序仓库 | https://github.com/yelle233/MoonBeam |
| 社区插件索引 | https://github.com/yelle233/MoonBeam-Plugins |

## 目录结构

```text
.
├── index.html              # 官网首页（书案卷轴排版、场景预览与交互式体验台）
├── 404.html                # 404 引导页（由构建脚本生成）
├── CNAME                   # 自定义域名配置（moonbeamapp.app）
├── .nojekyll               # 禁用 GitHub Pages Jekyll 处理，直接输出静态资源
├── assets/
│   ├── home.css / home.js  # 首页样式与交互脚本（主题同步、交互演示、Release 与贡献者拉取）
│   ├── site.css / site.js  # 文档站样式与交互脚本（明暗主题、全文检索与图片灯箱）
│   ├── search-index.json   # 文档全文搜索索引（由构建脚本生成）
│   ├── icon.png            # 站点与品牌图标
│   └── screenshots/        # 客户端界面截图
├── content/                # 各章节文档的 Markdown 源文件（01–10）
├── docs/                   # 构建生成的静态文档 HTML 页面（含章节导航、页内目录与翻页）
└── scripts/
    └── build.mjs           # 零第三方依赖的 Node.js 静态文档构建脚本
```

## 维护与构建

### 1. 修改首页

直接编辑 `index.html`、`assets/home.css` 或 `assets/home.js`。发布样式或脚本改动时，同步更新 `index.html` 中资源链接的查询版本号（`?v=...`）以刷新浏览器缓存。

### 2. 更新文档内容

编辑 `content/*.md` 后，使用 Node.js 22+ 重新生成 `docs/*.html`、`404.html` 与 `assets/search-index.json`：

```bash
node scripts/build.mjs
```

> 请勿手动修改 `docs/*.html`，再次运行构建脚本时会覆盖其中的改动。

## 本地预览

在仓库根目录启动任意静态文件服务器即可预览首页与文档：

```bash
python3 -m http.server 8080
```

随后在浏览器打开 `http://localhost:8080/`。

## 部署与许可

- 本分支为独立的静态站点分支，直接作为 GitHub Pages 发布源映射到 [https://moonbeamapp.app/](https://moonbeamapp.app/)。
- 站点内容与脚本遵循 **MIT License**。
