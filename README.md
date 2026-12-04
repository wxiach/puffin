# Puffin — 智能书签收藏与整理

![Version](https://img.shields.io/github/package-json/v/wxiach/neattab?style=flat-square&label=version&color=1d1d1f)
![Manifest V3](https://img.shields.io/badge/Manifest-V3-e05a2b?style=flat-square)
![Browser](https://img.shields.io/badge/Browser-Edge%20%7C%20Chrome-0078d4?style=flat-square)
![Offline First](https://img.shields.io/badge/Privacy-Offline%20First-248a3d?style=flat-square)

轻量浏览器书签助手，专注 **AI 智能收藏** 与 **深度思考批量整理**，所有数据直接保存在浏览器原生收藏夹中。

## 核心功能

### 智能收藏

点击浏览器工具栏图标即可收藏或更新当前页：
- **规范化查重**：自动识别已收藏网页（忽略 `http/https`、末尾 `/` 与追踪参数差异），避免重复收藏。
- **AI 命名与归类**：配置 DeepSeek API Key 后，结合页面标题、简介与正文内容自动精简标题并推荐最贴切的已有目录（支持 `AI / 原标题` 一键切换与候选分组直选）。
- **内容页识别**：文章、帖子与视频页优先归入「阅读清单」，与常用站点分开存放。

### 智能整理

从弹窗右上角设置入口或扩展选项弹窗进入，一站式预览确认后再写入：
- **深度思考批量整理**：默认开启 DeepSeek 深度思考，联动目录规划与书签归类，按目录聚类分批并支持按需勾选「优化名称 / 调整分类 / 整理目录」。
- **原生多级目录规划**：支持 2~3 级原生目录结构，可整体归入上级（保留细分类）、新建拆分、规范改名、合并同义重复目录及清理空目录。
- **规范化重复清理**：离线扫描书签栏及子目录中的重复链接，根目录与子目录同时存在时优先保留根目录快捷方式并清理子目录副本，其余情况保留最早收藏。

### 备份快照

每次执行智能整理或恢复前自动在本地保存一份快照（保留最近 10 份），支持随时手动存档与一键无损恢复。

## 安装与更新

1. 前往 [Releases](https://github.com/wxiach/neattab/releases) 下载最新压缩包并解压。
2. 打开 `edge://extensions`（Chrome 为 `chrome://extensions`），开启 **开发人员模式**。
3. 点击 **加载解压缩的扩展**，选择解压后的目录。

更新时下载新版覆盖原目录，在扩展管理页点击 **重新加载** 即可。
