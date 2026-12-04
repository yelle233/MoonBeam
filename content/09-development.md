# 源码构建

## 技术栈

| 层级 | 选型 |
| :--- | :--- |
| 桌面 | Electron 35 · electron-vite 3 · electron-builder 25 |
| 前端 | React 19 · TypeScript · Vite 6 |
| 渲染 | pdfjs-dist · marked · KaTeX · Mermaid · mammoth |
| 数据 | node:sqlite · FTS5 · safeStorage |

## 本地开发

需要 Node.js 22+。

```bash
git clone https://github.com/yelle233/MoonBeam.git
cd MoonBeam
npm ci
npm run dev
```

## 测试与打包

```bash
npm run typecheck         # 类型检查
npm test                  # 冒烟与回归测试
npm run build             # 生产构建

npm run build:win         # Windows x64 .exe
npm run build:mac:apple   # macOS arm64 .dmg / .zip
npm run build:mac:intel   # macOS x64 .dmg / .zip
npm run build:linux       # Ubuntu amd64 .deb
```

## 目录结构

```text
MoonBeam/
├── src/
│   ├── main/        # 主进程：数据库、AI 网关、搜索、插件、设置
│   ├── preload/     # window.api 安全桥接
│   ├── shared/      # 共享类型与预设
│   └── renderer/    # React 界面与阅读引擎
├── examples/        # 官方示例插件
├── tests/           # 自动化测试
└── .github/         # CI 与发布流水线
```

## 参与贡献

:::steps
- **反馈** | 在 [Issues](https://github.com/yelle233/MoonBeam/issues) 提交问题或建议
- **开发** | Fork 后基于 `dev` 分支新建特性分支
- **自测** | 通过 `npm run typecheck` 与 `npm test`
- **提交 PR** | CI 自动完成四平台构建验证
:::
