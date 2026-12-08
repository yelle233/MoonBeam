# 源码构建

## 技术栈

| 层级 | 选型 |
| :--- | :--- |
| 桌面 | Electron 35 · electron-vite 3 · electron-builder 26 |
| 移动 | Kotlin · Android WebView · Gradle（Android 8.0+） |
| 前端 | React 19 · TypeScript · Vite 6 |
| 渲染 | pdfjs-dist · marked · KaTeX · Mermaid · mammoth |
| 数据 | node:sqlite / Android SQLite · FTS5 · safeStorage |

## 本地开发

需要 Node.js 22+（构建 Android 另需 JDK 17 与 Android SDK）。

```bash
git clone https://github.com/yelle233/MoonBeam.git
cd MoonBeam
npm ci
npm run dev
```

## 测试与打包

```bash
npm run typecheck         # 桌面与移动端类型检查
npm test                  # 冒烟与回归测试
npm run build             # 桌面生产构建

npm run build:win         # Windows x64 .exe
npm run build:mac:apple   # macOS arm64 .dmg / .zip
npm run build:mac:intel   # macOS x64 .dmg / .zip
npm run build:linux       # Ubuntu amd64 .deb
npm run build:android     # Android .apk
```

## 目录结构

```text
MoonBeam/
├── src/
│   ├── main/        # 桌面主进程：数据库、EPUB 解析、AI 网关、搜索、插件、设置
│   ├── preload/     # window.api 安全桥接
│   ├── shared/      # 桌面与移动共享类型与预设
│   ├── renderer/    # 桌面 React 界面与阅读引擎
│   └── mobile/      # Android 移动端 React 界面与原生桥接
├── android/         # Kotlin 原生壳、SQLite 存储与 Gradle 工程
├── examples/        # 官方示例插件
├── tests/           # 自动化测试
└── .github/         # 五端 CI 与发布流水线
```

## 参与贡献

:::steps
- **反馈** | 在 [Issues](https://github.com/yelle233/MoonBeam/issues) 提交问题或建议
- **开发** | Fork 后基于 `dev` 分支新建特性分支
- **自测** | 通过 `npm run typecheck` 与 `npm test`
- **提交 PR** | CI 自动完成五端构建验证
:::
