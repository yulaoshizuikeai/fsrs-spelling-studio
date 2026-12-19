# FSRS 拼写工坊 (FSRS Spelling Studio)

基于 **Electron + FSRS-5 / FSRS-6** 的开源桌面端英语单词拼写练习应用，内置外研版高中英语选必一、选必二（2019/2020）词库，提供无边框桌面窗口、英/美双音标与真人发音（本地 MP3 批量预缓存）、盲听听写与错后重拼模式、机械轴体键盘音效、逐字母易错追踪、顽固词识别与原子级本地持久化。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## 核心特性

- **FSRS-5 / FSRS-6 记忆排程**：支持在 FSRS-5（19 参数）与 FSRS-6（21 参数）间切换，支持自定义学习步长（如 `1 5 10`）与 JSON 权重数组；区分**每日新词上限**（`dailyNewCap`）与**单轮批量**（`dailyNewLimit`），根据回忆用时与错拼次数智能推荐 `1-4` 评分，并支持 `Ctrl+Z` / `⌘Z` 撤销最近 10 次评分。
- **多样练习模式**：
  - **FSRS 排程 / 顺序拼写 / 随机抽查 / 错词专项**
  - **盲听听写模式**：隐藏释义（可选同时隐藏音标），切词自动朗读，点击或 `Alt+H` 窥探
  - **错后二次重拼**：出现拼错或查看答案后，需无提示零错重拼 1 遍才解锁评分
- **双音标与英美变体**：随发音口音自动切换英式/美式音标；标注教材 `UK` / `US` 标签，并支持设置拼写变体策略（接受并提示教材拼写 / 静默接受 / 严格校验）。
- **逐字母错拼追踪与顽固词**：按字母位记录错误热点与最近 5 次误拼历史，区分**错误轮次**与**错误按键次**；连续 3 次零错拼自动移出错词本；自动标记反复遗忘的**顽固词 (Leech)** 并在拼完横幅、错词本与统计面板高亮易错字母。
- **真人口语发音 + 离线批量预缓存**：优先拉取有道词典英/美音（`DictionaryAPI` 自动回退），支持 `0.72x` 慢速重播（`Shift+Tab`）以及按当前单元或全词库一键预缓存 MP3。
- **增强统计与学习日志 (`revlog`)**：记录最近 5000 条复习日志，提供统计范围切换（全部词库 / 当前筛选）、近 28/90/180 天热力图、未来 7/14/30 天到期预测、**近 30 天真实留存率 (True Retention)**、平均稳定性**遗忘曲线**与 **Top 顽固词/易错位**。
- **自定义词库与多格式导入导出**：支持在「编辑」中新增自定义词汇或批量导入 `CSV / TSV / TXT / JSON`；错词本支持搜索、排序、分页展开，并支持导出 **CSV**、**Anki TSV**、**Anki Cloze TSV** 与**可打印听写纸 HTML**。
- **专注拼写体验与安全持久化**：支持首字母/跟打/纯默写提示、音节分段/拼后展示、4 种机械轴体合成音效、浅色/深色主题与自动下一词倒计时细条。桌面端采用原子写入 + `.bak` 滚动备份，浏览器端采用 `localStorage + IndexedDB` 双重持久化（支持防抖写入与退出前自动刷盘）。

## 下载安装

前往 [Releases 页面](https://github.com/yulaoshizuikeai/fsrs-spelling-studio/releases) 下载对应平台的安装包或便携版：

- **Windows**：`FSRS-Spelling-Studio-*-Windows-Setup.exe`（安装版）或 `FSRS-Spelling-Studio-*-Windows-Portable.exe`（绿色便携版）
- **macOS**：`FSRS-Spelling-Studio-*-macOS-arm64.dmg`（Apple Silicon） / `x64.dmg`（Intel）
- **Linux**：`FSRS-Spelling-Studio-*-Linux-x64.AppImage` / `.tar.gz`

> 提示：打包版的用户学习进度与音频缓存自动保存在系统应用数据目录中，可在应用内「设置 → 打开数据目录」一键直达。

## 快捷键

- `Ctrl + K`（macOS：`⌘K`）：查词直达（支持状态筛选与试听）
- `Tab`：正常语速朗读当前单词
- `Shift + Tab`：慢速朗读（`0.72x`）
- `Alt + H`：显示 / 隐藏答案
- `Ctrl + Z`（macOS：`⌘Z`）：撤销上一次评分（最多 10 步）
- `Backspace`：退格
- `1 - 4`：FSRS 记忆评分（重来 / 困难 / 良好 / 简单）
- `Space` / `Enter`：接受推荐评分并进入下一词
- `Esc` / `Right`：跳过当前词
- `Left`：返回上一词（只读回看）

## 本地开发

```bash
git clone https://github.com/yulaoshizuikeai/fsrs-spelling-studio.git
cd fsrs-spelling-studio
npm install
npm start
```

语法检查与测试：

```bash
npm run check      # 校验全部主进程与渲染进程 JS 语法
npm test           # 运行 FSRS 单元测试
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
├── scripts/                  # 词库构建与增强脚本
├── tests/                    # FSRS 核心单元测试
└── src/
    ├── main/                 # Electron 主进程（窗口、原子持久化、发音缓存、IPC）
    └── renderer/             # 渲染进程
        ├── index.html        # 主界面结构与 CSP 安全策略
        ├── styles/           # tokens / layout / components 设计令牌与样式
        └── js/               # fsrs / storage / audio / exporter / analytics / app
```

## 开源协议

基于 [MIT License](LICENSE) 开源。
