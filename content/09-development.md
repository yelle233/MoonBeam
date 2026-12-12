# 源码构建

## 技术栈

| 层级 | 选型 |
| :--- | :--- |
| 桌面 | Electron 35 · electron-vite 3 · electron-builder 26 |
| 移动 | Kotlin · Android WebView · Gradle 8.11（Android 8.0+） |
| 前端 | React 19 · TypeScript · Vite 6 |
| 渲染 | pdfjs-dist · marked · KaTeX · Mermaid · mammoth |
| 数据 | node:sqlite / Android SQLite · FTS5 · safeStorage / Keystore |

## 本地开发

需要 Node.js 22+（构建 Android 另需 JDK 17 与 Android SDK）。

```bash
git clone https://github.com/yelle233/MoonBeam.git
cd MoonBeam
npm ci
npm run dev
```

## 测试与五端构建

```bash
npm run typecheck         # node / web / mobile 三套 tsconfig 校验
npm test                  # 90+ 项核心模块、插件运行时与回归测试
npm run build             # 桌面生产构建
npm run build:mobile      # 构建移动端静态资源并输出至 Android assets

npm run build:win         # Windows x64 .exe
npm run build:mac:apple   # macOS arm64 .dmg / .zip
npm run build:mac:intel   # macOS x64 .dmg / .zip
npm run build:linux       # Ubuntu amd64 .deb
npm run build:android     # 打包 signed/debug Android .apk
```

本地签发正式 Android Release APK 时，在 `android/keystore.properties` 配置 `storeFile`、`storePassword`、`keyAlias` 与 `keyPassword`（已由 `.gitignore` 忽略）。推送 `v*` 标签后，CI 通过 `scripts/ci-packages.mjs` 自动完成产物检验、生成带 `sha256` 校验的 `latest.json` 并上传五端安装包。

## 目录与关键入口

```text
MoonBeam/
├── src/
│   ├── shared/      # 桌面与移动共享类型、外观预设与插件清单校验（plugins.ts）
│   ├── main/        # Electron 主进程：数据库、EPUB、AI 网关、插件管理（pluginManager.ts）、更新安装器（updateInstaller.ts）
│   ├── preload/     # window.api 安全桥接
│   ├── renderer/    # 桌面 React UI、SDK v2 运行时（pluginRuntime.ts）与分页引擎（flowPager.ts）
│   └── mobile/      # Android 移动端 UI、原生桥接（nativeBridge.ts）与插件市场面板
├── android/         # Kotlin 原生壳（MainActivity.kt、PluginStore.kt、LlmClient.kt、AppUpdater.kt）
├── examples/        # SDK v2 官方示例插件（reading-companion-plugin）
├── scripts/         # Android 构建脚本、icon 生成与 Release SHA-256 校验
├── tests/           # 冒烟与回归测试（tests/smoke.mjs）
└── .github/         # 五端 CI 与 Release 发布工作流
```

## 参与贡献

:::steps
- **反馈** | 在 [Issues](https://github.com/yelle233/MoonBeam/issues) 提交问题或建议
- **开发** | Fork 后基于 `dev` 分支新建特性分支
- **自测** | 确保 `npm run typecheck`、`npm test` 与 `npm run build:mobile` 全部通过
- **提交 PR** | CI 自动完成五端构建与 Ubuntu 容器安装校验
:::
