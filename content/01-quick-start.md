# 快速开始

本地优先的 AI 精读工作空间。阅读、批注与导出全部离线可用，AI 功能按需接入。

![MoonBeam 阅读界面](../assets/screenshots/01-overview-light.png)

## 下载安装

前往 [GitHub Releases](https://github.com/yelle233/MoonBeam/releases) 下载对应安装包。

| 平台 | 架构 / 系统要求 | 安装包 |
| :--- | :--- | :--- |
| Windows | `x64` | `.exe` |
| macOS | Apple Silicon `arm64` | `.dmg` / `.zip` |
| macOS | Intel `x64` | `.dmg` / `.zip` |
| Ubuntu 22.04 / 24.04 / 26.04 | `amd64` | `.deb` |
| Android | Android 8.0+ | `.apk` |

### macOS 提示「已损坏」

先在「系统设置 → 隐私与安全性」点击「仍要打开」，无效时执行：

```bash
xattr -cr /Applications/MoonBeam.app
```

### Ubuntu 安装与卸载

```bash
sudo apt install ./MoonBeam-*-linux-amd64.deb   # 安装
sudo apt purge moonbeam                          # 卸载，保留个人数据
```

### Android 安装

下载 `MoonBeam-*-android.apk` 直接安装（支持 Android 8.0 及以上），除本地文件选择器导入外，也可在系统文件管理或其他应用中通过「分享」直接将文档发送到 MoonBeam。

## 三步上手

:::steps
- **导入文档** | 拖入窗口或按 <kbd>Ctrl</kbd>+<kbd>O</kbd>，支持 PDF、Markdown、DOCX、TXT、EPUB
- **划词或框选** | 选中文字弹出 译 / 释 / 记 / 问，按住 <kbd>Alt</kbd> 拖拽框选公式与图表
- **接入模型** | 「设置 → 模型接口」选择服务商，填入 API Key，测试连接后保存
:::

macOS 下 <kbd>Ctrl</kbd> 对应 <kbd>⌘</kbd>，<kbd>Alt</kbd> 对应 <kbd>⌥</kbd>。完成以上准备后，可直接按 [完整使用教程](./usage-tutorial) 上手桌面端、手机端与插件功能。

> [!tip] 本地模型免密钥
> 本机运行 Ollama 或 LM Studio 时可直接选用，详见 [模型与搜索](./models-and-search)。
