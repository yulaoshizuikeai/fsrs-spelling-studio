# FSRS 拼写工坊 (FSRS Spelling Studio)

基于 **Electron + FSRS-5** 的开源桌面端英语单词拼写练习应用，内置外研版高中英语选必一、选必二（2019/2020）词库，提供无边框桌面窗口、在线真人发音（本地 MP3 缓存）、机械轴体键盘音效、FSRS 间隔重复排程与原子级本地持久化。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## 核心特性

- **FSRS-5 记忆排程**：内置 19 参数 FSRS-5 调度引擎，自动计算最佳复习时机与记忆保留率预测。
- **四种练习模式**：FSRS 排程、顺序拼写、随机抽查、错词专项。
- **真人口语发音 + 离线缓存**：优先拉取有道词典英/美音（`DictionaryAPI` 自动回退），自动将 MP3 缓存到本地，重播零延迟并支持离线学习。
- **专注拼写体验**：支持首字母提示、音节分段/拼完展示、4 种机械轴体合成音效、浅色/深色主题与自定义词汇编辑。
- **安全本地持久化**：桌面端采用原子写入 + `.bak` 滚动备份，支持 JSON 导出与导入。

## 下载安装

前往 [Releases 页面](https://github.com/yulaoshizuikeai/fsrs-spelling-studio/releases) 下载对应平台的安装包或便携版：

- **Windows**：`FSRS-Spelling-Studio-*-Windows-Setup.exe`（安装版）或 `FSRS-Spelling-Studio-*-Windows-Portable.exe`（绿色便携版）
- **macOS**：`FSRS-Spelling-Studio-*-macOS-arm64.dmg`（Apple Silicon） / `x64.dmg`（Intel）
- **Linux**：`FSRS-Spelling-Studio-*-Linux-x64.AppImage` / `.tar.gz`

> 提示：打包版的用户学习进度与音频缓存自动保存在系统应用数据目录中，可在应用内「设置 → 打开数据目录」一键直达。

## 快捷键

- `Ctrl + K`：查词直达
- `Tab`：朗读当前单词
- `Alt + H`：显示答案
- `Backspace`：退格
- `1 - 4`：FSRS 记忆评分（重来 / 困难 / 良好 / 简单）
- `Space`：接受推荐并进入下一词
- `Left / Right`：切换上/下一词

## 本地开发

```bash
git clone https://github.com/yulaoshizuikeai/fsrs-spelling-studio.git
cd fsrs-spelling-studio
npm install
npm start
```

如需本地打包构建：

```bash
npm run pack       # 仅生成未压缩目录用于快速验证
npm run build:win  # 构建 Windows 安装包与便携版
```

## 自动发布 (GitHub Actions)

本仓库已配置 GitHub Actions 自动构建与发布工作流（[`.github/workflows/release.yml`](.github/workflows/release.yml)）：

1. 更新 `package.json` 中的 `version` 并提交。
2. 推送形如 `v2.0.0` 的版本标签：
   ```bash
   git tag v2.0.0
   git push origin v2.0.0
   ```
3. GitHub Actions 将自动在 Windows / macOS / Linux 环境下构建安装包，并自动创建对应版本的 GitHub Release 与 Release Notes。也可在仓库 **Actions → Release** 中手动点击 **Run workflow** 触发。

## 项目结构

```text
fsrs-spelling-studio/
├── package.json              # 应用元信息、依赖与 electron-builder 配置
├── assets/                   # 应用图标 (icon.png / icon.ico)
├── data/                     # 607 条外研版选必一/选必二词库 (words.js / words.json)
├── scripts/
│   └── build_data.py         # 词库合并构建脚本
└── src/
    ├── main/                 # Electron 主进程（窗口、原子持久化、发音缓存、IPC）
    └── renderer/             # 渲染进程（界面、样式令牌、FSRS-5 引擎、交互控制）
```

## 开源协议

基于 [MIT License](LICENSE) 开源。
