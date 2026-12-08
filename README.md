<img src="public/icons/128.png" alt="Puffin" width="72" />

# Puffin

![Version](https://img.shields.io/github/package-json/v/wxiach/puffin?style=flat&label=version&color=1d1d1f)
![Browser](https://img.shields.io/badge/-Edge%20%7C%20Chrome-4285F4?style=flat&logo=googlechrome&logoColor=white&logoSize=auto&labelColor=555)

浏览器书签收藏与整理扩展，直接读写浏览器自带收藏夹。

## 功能

- **收藏与查重**：收藏或修改当前网页，自动识别已保存的重复链接；文章、帖子和视频类网页默认归入「阅读清单」。
- **离线去重与快照**：未配置 API Key 时可扫描并清理重复书签；每次批量整理或恢复前自动保存本地快照（保留最近 10 份），可随时还原。
- **AI 命名与批量整理**：配置 DeepSeek API Key 后，可根据页面内容推荐标题和文件夹，或批量调整文件夹结构与书签名称（写入前预览确认）。

## 安装与更新

1. 前往 [Releases](https://github.com/wxiach/puffin/releases) 下载最新压缩包并解压。
2. 打开 `edge://extensions`（Chrome 打开 `chrome://extensions`），开启「开发人员模式」。
3. 点击「加载解压缩的扩展」，选择解压后的文件夹。

更新时覆盖原文件夹，在扩展管理页点击「重新加载」。

## 本地开发

```bash
pnpm install
pnpm run check
```

## 项目结构

```text
├── public/
│   └── manifest.json        # 扩展清单与权限声明
├── src/
│   ├── pages/               # 弹窗与设置页入口
│   ├── components/          # 界面组件与批量整理视图
│   ├── lib/                 # 书签读写、去重、快照与 AI 逻辑
│   └── styles/globals.css   # 主题变量与 0px 直角样式
├── tests/
│   └── run-tests.ts         # 核心逻辑与规范测试
└── package.json
```
