# magpie-antigravity-quota-readonly

[![Tests](https://github.com/DiYi1999/magpie-antigravity-quota-readonly/actions/workflows/test.yml/badge.svg)](https://github.com/DiYi1999/magpie-antigravity-quota-readonly/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> **[English](README.md)** | **[简体中文](README.zh-CN.md)**

将 **Google Antigravity (`agy`)** 剩余额度原生展示在 **Magpie 的「用量」总览页与系统托盘** 中，与 ChatGPT、Claude、Command Code 等并排显示——**不涉及任何模型反代、不接触 Google 账号凭据、不进行任何后台 `agy /usage` 高频查询**。

<!-- 截取 Magpie「用量」页效果图保存至 assets/preview.png 后，取消下面一行的注释即可在主页展示： -->
<!-- ![Magpie 用量页效果图](assets/preview.png) -->

---

## 核心说明

### 1. 用途
将 Antigravity (`agy`) 的各模型池剩余配额（5 小时 / 周额度、剩余百分比与重置倒计时）**直接显示在 Magpie 原生的「用量」界面与托盘卡片中**，让你在一个面板里统一查看所有 AI 订阅用量，无需来回切终端或单独开网页。

### 2. 背景
Google Gemini 与 Antigravity 严禁通过反代等方式将订阅模型转发给 Codex、Claude Code 等第三方工具使用。即使你只打算看剩余额度、完全不反代对话，第三方插件若复用 Google OAuth 凭据或通过后台高频轮询 `agy /usage`（`agy -p /usage`），同样可能触发自动风控机制，导致账号被误伤封禁。

### 3. 核心特色（以账号安全为最高优先级）
- **被动采集额度**。插件只接收官方 `statusLine` 输入，Magpie 读取脱敏后的本地快照。插件发起的模型请求和 `agy /usage` 查询均为零。
- **原生融入 Magpie「用量」页**：直接以 Magpie 原生环形进度条呈现，与其他供应商订阅并排展示，支持托盘快捷查看。
- **零模型暴露**：向 Magpie 声明暴露 `0` 个模型（`models: {}`）并在 `loader.fetch` 层显式拒绝一切请求，绝不混入任何 Agent 的模型选择器。
- **无损兼容与隐私脱敏**：一键挂载前自动双重备份 `settings.json`，无损链式兼容既有的 `agy-hud` / `agy-powerline` 状态栏；落盘前严格剥离 `email`、`session_id`、`conversation_id`、`transcript_path`、`cwd`、`vcs` 等敏感字段。

### 4. 技术手段
完全摒弃“模型反代”与“定时轮询 `agy /usage`”，将**数据采集**与**Magpie 展示**彻底解耦为纯本地被动链路：

```text
日常在官方 `agy` CLI 中正常对话
        │  （官方 `statusLine` 钩子顺手推送，0 额外上游请求）
        ▼
bin/statusline-tee.mjs  ──►  脱敏后原子写入本地 JSON 缓存
                                      │
                                      │  （纯读本机文件：0 网络请求、0 子进程启动）
                                      ▼
Magpie 原生用量页 & 托盘  ◄──  零模型只读插件（`magpie-antigravity-quota-readonly`）
```

- **仅通过官方 `statusLine` 钩子被动采集**：日常正常使用官方 `agy` 对话时，`agy` 自身生命周期会通过标准输入把当前配额状态推给 `bin/statusline-tee.mjs`，脚本剥离隐私字段后原子写入本地缓存，不产生任何额外网络请求。
- **Magpie 侧纯读本地缓存文件**：插件的 `auth.usage()` 只读取本地约 1KB 的 JSON 缓存文件；无论 Magpie 用量页或托盘刷新多勤快，对 Google 服务端都是 **0 网络请求、0 `agy` 子进程**。
- **可选手动导入（Option C）**：若很久未在终端使用 `agy`，可由你自己在终端手动跑一次官方命令并将输出管道导入本地缓存，全程无第三方代调争议。

---

## 与传统插件对比

| 维度 / 风险面 | 传统反代或轮询插件 | `magpie-antigravity-quota-readonly` |
| :--- | :--- | :--- |
| 模型反代 / 转发 | 是（向网关注册模型） | **否（暴露 `0` 模型，显式阻断 `fetch`）** |
| 接触 Google OAuth 凭据 | 通常需要 | **否（仅本地占位标签激活卡片）** |
| 后台轮询 `agy /usage` | 是（存在风控误伤风险） | **否（Magpie 侧 `0` 子进程调用）** |
| Magpie 侧网络请求 | 有 | **0 请求（纯读本地 JSON 文件）** |
| Magpie 原生用量页 & 托盘展示 | 部分受限或已被停查 | **原生环形卡片并排展示** |

---

## 快速上手（3 步）

### 1. 克隆到固定目录并挂载官方 `statusLine` 钩子

> **重要提醒**：`npm run setup` 会把仓库里 `bin/statusline-tee.mjs` 的绝对路径写入 `agy` 的 `settings.json`。请将本仓库克隆到一个固定目录，**安装完成后不要删除或移动该目录**。

```bash
git clone https://github.com/DiYi1999/magpie-antigravity-quota-readonly.git
cd magpie-antigravity-quota-readonly

# 运行自动化测试（需 Node.js 18+）
npm test

# 一键挂载官方 statusLine 钩子（自动双备份并无损兼容既有 HUD）
npm run setup
```

### 2. 将插件装入 Magpie

推荐直接从本地克隆目录安装：

```bash
magpie plugin add /绝对路径/magpie-antigravity-quota-readonly
```

也支持通过 GitHub 远程直装插件本体（仍需在本地保留一次仓库目录并运行 `npm run setup` 以生成本地配额缓存）：

```bash
magpie plugin add github:DiYi1999/magpie-antigravity-quota-readonly
```

### 3. 在 Magpie 中激活本地只读卡片

1. 打开 Magpie → 进入 **Providers（供应商）** → 找到 **Antigravity (Read-Only)** 点击登录。
2. 输入框随便填 `local`（或自定义 `quota-cache.json` 的绝对路径）保存，**无需登录 Google 账号**。
3. 切到 **用量（Usage）** 页面或点开托盘：下次在终端用 `agy` 正常对话后，AGY 的 5 小时 / 周额度环形卡片就会自动出现并保持更新。

---

## 可选：终端手动导入快照（Option C）

如果长时间没在终端打开 `agy`，想手动同步一次最新余额到 Magpie 用量页，可在你自己的终端执行：

```bash
# agy >= 1.5.22
agy usage --output-format json | node bin/setup.mjs import

# 旧版 agy
agy -p "/usage" --output-format json | node bin/setup.mjs import
```

随时可以运行自检命令查看钩子挂载状态与 Magpie 卡片预览数据：

```bash
npm run doctor
```

---

## 本地文件清单与卸载还原

- **本地脱敏缓存文件**：
  - Windows：`%LOCALAPPDATA%\magpie-antigravity-quota-readonly\quota-cache.json`
  - macOS / Linux：`~/.cache/magpie-antigravity-quota-readonly/quota-cache.json`（或 `$XDG_CACHE_HOME/magpie-antigravity-quota-readonly/quota-cache.json`）
- **仅在执行 `npm run setup` / `npm run uninstall-hook` 时读写**：
  - `~/.gemini/antigravity-cli/settings.json`（修改前自动保留原始备份）

如需卸载并无损恢复你原本的 `agy` `statusLine` 配置，只需执行：

```bash
npm run uninstall-hook
```

## 开源协议

MIT © [DiYi1999](https://github.com/DiYi1999)
