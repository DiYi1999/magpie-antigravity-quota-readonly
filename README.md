# magpie-antigravity-quota-readonly

[![Tests](https://github.com/DiYi1999/magpie-antigravity-quota-readonly/actions/workflows/test.yml/badge.svg)](https://github.com/DiYi1999/magpie-antigravity-quota-readonly/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> **[English](README.md)** | **[简体中文](README.zh-CN.md)**

Display your **Google Antigravity (`agy`)** quota natively inside **Magpie's Usage page and tray menu** — side-by-side with ChatGPT, Claude, and Command Code — with **zero model proxying, zero Google OAuth access, and zero background `agy /usage` polling**.

<!-- After capturing a screenshot of Magpie's Usage page, save it to assets/preview.png and uncomment the line below: -->
<!-- ![Magpie Usage Page Preview](assets/preview.png) -->

---

## At a Glance

### 1. Purpose
Bring your Antigravity (`agy`) remaining quota (5-hour / weekly pools and reset countdowns) directly into **Magpie's native Usage overview page and system tray cards**, giving you a single unified place to track all your AI coding subscriptions alongside other providers.

### 2. Background
Google Gemini and Antigravity strictly prohibit reverse-proxying subscription models to third-party coding agents (such as Codex or Claude Code). Even if you only want to check remaining quota without proxying model inference, third-party tools that reuse Google OAuth tokens or repeatedly poll `agy /usage` (`agy -p /usage`) in the background can still trigger automated anti-abuse enforcement and risk false-positive account restrictions.

### 3. Key Highlights (Account Safety First)
- **Passive quota capture** uses Antigravity's official `statusLine` input. Magpie reads the sanitized local snapshot. The plugin sends zero model requests and runs zero `agy /usage` queries.
- **Native Magpie Usage Integration**: Renders Antigravity quota rings directly inside Magpie's built-in **Usage** page and tray menu — no separate dashboard required.
- **Zero Models Exposed**: Exposes `0` models to Magpie (`models: {}`) and blocks all inference `fetch` calls, so it never appears in Agent model pickers.
- **Transparent HUD Compatibility & Privacy**: Automatically backs up `settings.json`, chains seamlessly with existing `statusLine` HUDs (e.g., `agy-hud`, `agy-powerline`), and strips sensitive fields (`email`, `session_id`, `conversation_id`, `transcript_path`, `cwd`, `vcs`) before saving locally.

### 4. Technical Approach
Instead of proxying APIs or polling `agy /usage`, this plugin separates **quota collection** from **Magpie display** using strictly local, passive mechanics:

```text
Normal chat in official `agy` CLI
        │  (official `statusLine` hook — 0 extra API calls)
        ▼
bin/statusline-tee.mjs  ──►  Sanitized local JSON cache (atomic write)
                                      │
                                      │  (pure local file read — 0 network, 0 CLI subprocesses)
                                      ▼
Magpie Usage Page & Tray  ◄──  Zero-model read-only provider (`magpie-antigravity-quota-readonly`)
```

- **Passive Official `statusLine` Hook**: Whenever you normally use the official `agy` CLI, its built-in `statusLine` hook pushes the current quota snapshot to `bin/statusline-tee.mjs`, which strips PII and atomically writes a tiny local JSON cache.
- **Pure Local File Read in Magpie**: Magpie's `auth.usage()` hook only reads that local JSON file. No matter how frequently Magpie refreshes its Usage page or tray, it generates **0 network requests** and spawns **0 `agy` subprocesses**.
- **Optional User-Initiated Import (Option C)**: If you haven't chatted in `agy` recently, you can manually run `agy usage --output-format json` in your own terminal and pipe it into the local cache.

---

## Comparison with Traditional Plugins

| Capability / Risk Surface | Traditional Proxy / Polling Plugins | `magpie-antigravity-quota-readonly` |
| :--- | :--- | :--- |
| Model reverse-proxying | Yes (registers models in gateway) | **No (`0` models, `fetch` blocked)** |
| Accesses Google OAuth tokens | Often yes | **No (local placeholder sign-in only)** |
| Background `agy /usage` polling | Yes (risk of anti-abuse triggers) | **No (`0` subprocesses from Magpie)** |
| Network requests from Magpie | Yes | **Zero (reads local JSON file only)** |
| Shows in Magpie native Usage & Tray | Varies / blocked on `agy-cli` | **Yes (native quota rings)** |

---

## Quick Start (3 Steps)

### 1. Clone to a Permanent Folder & Mount the Official `statusLine` Hook

> **Important**: `npm run setup` registers the absolute path of `bin/statusline-tee.mjs` inside `agy`'s `settings.json`. Clone this repository into a permanent directory and **do not delete or move the folder** after setup.

```bash
git clone https://github.com/DiYi1999/magpie-antigravity-quota-readonly.git
cd magpie-antigravity-quota-readonly

# Verify all tests pass locally (Node.js 18+)
npm test

# Mount the official agy statusLine hook (backs up settings.json & preserves existing HUDs)
npm run setup
```

### 2. Install into Magpie

Install from your local cloned folder (recommended):

```bash
magpie plugin add /absolute/path/to/magpie-antigravity-quota-readonly
```

Or install the Magpie plugin directly from GitHub (you still need a local checkout or hook setup once to feed the local cache):

```bash
magpie plugin add github:DiYi1999/magpie-antigravity-quota-readonly
```

### 3. Activate the Local Read-Only Card in Magpie

1. Open Magpie → **Providers** → select **Antigravity (Read-Only)** and click **Sign in**.
2. Enter `local` (or a custom path to your `quota-cache.json`) and save — no Google account login is required.
3. Open **Usage** (or the tray menu). After your next chat in `agy`, your Antigravity quota rings appear alongside your other subscriptions.

---

## Optional: Manual Terminal Import (Option C)

If you haven't used `agy` recently and want to update the local snapshot manually from your own terminal:

```bash
# agy >= 1.5.22
agy usage --output-format json | node bin/setup.mjs import

# Older agy versions
agy -p "/usage" --output-format json | node bin/setup.mjs import
```

Inspect your current setup and preview the parsed card anytime:

```bash
npm run doctor
```

---

## Local Files & Uninstallation

- **Local Cache File** (PII stripped before write):
  - Windows: `%LOCALAPPDATA%\magpie-antigravity-quota-readonly\quota-cache.json`
  - macOS / Linux: `~/.cache/magpie-antigravity-quota-readonly/quota-cache.json` (or `$XDG_CACHE_HOME/magpie-antigravity-quota-readonly/quota-cache.json`)
- **Modified Only During `npm run setup` / `npm run uninstall-hook`**:
  - `~/.gemini/antigravity-cli/settings.json` (dual backups saved automatically before modification)

To cleanly remove the hook and restore your original `agy` `statusLine` configuration:

```bash
npm run uninstall-hook
```

## License

MIT © [DiYi1999](https://github.com/DiYi1999)
