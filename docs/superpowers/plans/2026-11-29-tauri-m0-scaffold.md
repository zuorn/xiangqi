# TCHESS Tauri 迁移 M0（脚手架）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在现有仓库中搭出可构建、可运行的 Tauri 2 + Vue 3 + TS 应用骨架与 Rust Cargo workspace，作为后续 M1–M6 迁移的地基。

**Architecture:** 前端在 `web/`（Vue 3 + Vite，通过 Tauri invoke 与后端通信）；Rust 按 Cargo workspace 组织（`crates/xq-core` 领域库 + `src-tauri` 薄壳）；JavaFX 源码原位冻结，不做改动。M0 结束时应用能起窗口并通过 CI 检查，但还没有棋盘功能。

**Tech Stack:** Tauri 2、Vue 3.5、TypeScript、Vite、Pinia、Rust stable（MSVC）、GitHub Actions。

**Spec:** `docs/superpowers/specs/2026-11-29-tauri-migration-design.md`

## Global Constraints

- 目标平台：Windows 优先（WebView2、MSVC 工具链、NSIS 打包）。
- 新代码只放在 `web/`、`crates/`、`src-tauri/`；**不得移动或修改 `src/main/java` 下 Java 源码**（冻结为 2.x 维护线）。
- 前端不承载领域逻辑；规则/格式/协议一律进 Rust crate（M1 起体现）。
- 界面文案使用中文；标识符用英文。
- 本仓库约定：**AI 不执行 `git commit` / `git push`**，每个任务完成后提示作者本人提交（建议在 `tauri/v3` 分支上工作）。
- 构建命令一律从仓库根目录执行；包管理器使用 npm（生成并提交 `package-lock.json`）。
- 应用标识 `com.sojourners.chess` 与旧版保持一致（影响配置/安装目录，不可随意更换）。
- Node ≥ 24、Rust stable ≥ 1.80、`x86_64-pc-windows-msvc`。

---

### Task 1: 前端 web/ 脚手架（Vue 3 + TS + Vite + Pinia）

**Files:**
- Create: `package.json`
- Create: `vite.config.ts`
- Create: `tsconfig.json`
- Create: `web/index.html`
- Create: `web/src/main.ts`
- Create: `web/src/App.vue`
- Create: `web/src/vite-env.d.ts`
- Create: `web/src/styles/base.css`
- Create: `.gitignore`

**Interfaces:**
- Consumes: 无（首个任务）。
- Produces: npm scripts `dev`（Vite 开发服务器，端口 1420）、`build`（vue-tsc 类型检查 + 产物输出到 `dist/`）；`web/src/` 作为全部前端源码根；后续任务在 `web/src/services/ipc.ts`、`web/src/stores/` 中扩展。

- [ ] **Step 1: 创建 `package.json`**

```json
{
  "name": "tchess",
  "private": true,
  "version": "3.0.0-alpha.1",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vue-tsc --noEmit && vite build",
    "preview": "vite preview",
    "tauri": "tauri"
  },
  "dependencies": {
    "@tauri-apps/api": "^2.2.0",
    "pinia": "^3.0.1",
    "vue": "^3.5.13"
  },
  "devDependencies": {
    "@tauri-apps/cli": "^2.2.5",
    "@vitejs/plugin-vue": "^5.2.1",
    "typescript": "~5.7.3",
    "vite": "^6.1.0",
    "vue-tsc": "^2.2.0"
  }
}
```

- [ ] **Step 2: 创建 `vite.config.ts`**

```ts
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

export default defineConfig({
  root: "web",
  plugins: [vue()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/crates/**", "**/target/**"] }
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    target: "chrome120"
  }
});
```

- [ ] **Step 3: 创建 `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "jsx": "preserve",
    "resolveJsonModule": true,
    "esModuleInterop": true,
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "skipLibCheck": true,
    "noEmit": true,
    "types": ["vite/client"]
  },
  "include": ["web/src/**/*.ts", "web/src/**/*.d.ts", "web/src/**/*.vue", "vite.config.ts"]
}
```

- [ ] **Step 4: 创建 `web/index.html`**

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>TCHESS</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

- [ ] **Step 5: 创建 `web/src/main.ts`、`web/src/App.vue`、`web/src/vite-env.d.ts`、`web/src/styles/base.css`**

`web/src/main.ts`:

```ts
import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./App.vue";
import "./styles/base.css";

createApp(App).use(createPinia()).mount("#app");
```

`web/src/App.vue`:

```vue
<script setup lang="ts">
import { onMounted, ref } from "vue";

const version = ref("dev");

onMounted(async () => {
  // M0 阶段后端命令只有一个 app_version；浏览器里跑 vite 时优雅降级。
  if ("__TAURI_INTERNALS__" in window) {
    const { invoke } = await import("@tauri-apps/api/core");
    version.value = await invoke<string>("app_version");
  }
});
</script>

<template>
  <main class="app-shell">
    <h1 class="title">TCHESS <span class="version">v{{ version }}</span></h1>
    <p class="hint">Tauri 迁移脚手架（M0）。规则内核与棋盘将在 M1 接入。</p>
  </main>
</template>
```

`web/src/vite-env.d.ts`:

```ts
/// <reference types="vite/client" />
```

`web/src/styles/base.css`:

```css
:root {
  --bg: #1e1f22;
  --bg-panel: #2b2d31;
  --fg: #e6e6e6;
  --fg-dim: #9aa0a6;
  --accent: #c8402f;
  color-scheme: dark;
}

* {
  box-sizing: border-box;
}

html,
body,
#app {
  height: 100%;
  margin: 0;
}

body {
  background: var(--bg);
  color: var(--fg);
  font-family: "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif;
  user-select: none;
}

.app-shell {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  gap: 8px;
}

.title {
  margin: 0;
  font-weight: 600;
}

.version {
  color: var(--fg-dim);
  font-size: 0.6em;
  font-weight: 400;
}

.hint {
  margin: 0;
  color: var(--fg-dim);
}
```

- [ ] **Step 6: 创建 `.gitignore`**

```gitignore
node_modules/
dist/
target/
src-tauri/gen/schemas/
*.local
.DS_Store
```

- [ ] **Step 7: 安装依赖并验证构建**

Run: `npm install`
Expected: 生成 `package-lock.json`，无 error。

Run: `npm run build`
Expected: `vue-tsc` 无类型错误；生成 `dist/index.html` 与 `dist/assets/*`。

- [ ] **Step 8: 提示作者提交**

建议命令（由作者本人执行）：

```bash
git add package.json package-lock.json vite.config.ts tsconfig.json web/ .gitignore
git commit -m "chore(web): scaffold Vue3 + TS + Vite frontend for Tauri migration"
```

---

### Task 2: Rust workspace + xq-core 骨架 + Tauri 壳

**Files:**
- Create: `Cargo.toml`（workspace 根）
- Create: `crates/xq-core/Cargo.toml`
- Create: `crates/xq-core/src/lib.rs`
- Create: `src-tauri/Cargo.toml`
- Create: `src-tauri/build.rs`
- Create: `src-tauri/tauri.conf.json`
- Create: `src-tauri/capabilities/default.json`
- Create: `src-tauri/src/main.rs`
- Create: `src-tauri/src/lib.rs`
- Create: `src-tauri/icons/*`（由 `tauri icon` 生成）
- Modify: `web/src/App.vue`（已按 Task 1 版本包含 `app_version` 调用，无需再改）

**Interfaces:**
- Consumes: Task 1 的 `dist/`（`frontendDist`）与 npm scripts。
- Produces: crate `xq-core`（后续 M1 在此填充 `board`/`fen`/`moves`/`notation` 模块）；Tauri 命令 `app_version() -> &'static str`；主窗口 label `main`；应用标识 `com.sojourners.chess`。

- [ ] **Step 1: 创建 workspace 根 `Cargo.toml`**

```toml
[workspace]
resolver = "2"
members = ["crates/xq-core", "src-tauri"]

[workspace.package]
version = "3.0.0-alpha.1"
edition = "2021"
license = "GPL-3.0-only"

[workspace.dependencies]
serde = { version = "1", features = ["derive"] }
serde_json = "1"
```

- [ ] **Step 2: 创建 `crates/xq-core` 并先写失败测试**

`crates/xq-core/Cargo.toml`:

```toml
[package]
name = "xq-core"
version.workspace = true
edition.workspace = true
license.workspace = true

[dependencies]
serde = { workspace = true }

[dev-dependencies]
serde_json = { workspace = true }
```

`crates/xq-core/src/lib.rs`（先只有测试，不含实现）：

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn red_pieces_are_uppercase() {
        assert!(is_red('K'));
        assert!(is_red('P'));
        assert!(!is_red('k'));
        assert!(!is_red('p'));
        assert!(!is_red(' '));
    }

    #[test]
    fn init_fen_constant_is_standard_opening() {
        assert_eq!(
            INIT_FEN,
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"
        );
    }
}
```

Run: `cargo test -p xq-core`
Expected: 编译失败（`is_red`、`INIT_FEN` 未定义）——确认测试先红。

- [ ] **Step 3: 实现最小 xq-core**

`crates/xq-core/src/lib.rs`（在测试模块之前加入）：

```rust
//! 象棋规则内核。棋盘约定与 Java 版一致：
//! 10 行 x 9 列，`grid[row][col]`，红方大写、黑方小写，空格为 `' '`。
//! 引擎着法格式为 `a0a1`（列 a-i + 行 9-0，行号自下而上）。

pub const INIT_FEN: &str =
    "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";

/// 红方棋子为大写字母。
pub fn is_red(c: char) -> bool {
    c.is_ascii_uppercase()
}
```

Run: `cargo test -p xq-core`
Expected: 2 passed。

- [ ] **Step 4: 创建 src-tauri 壳**

`src-tauri/Cargo.toml`:

```toml
[package]
name = "tchess"
version.workspace = true
edition.workspace = true
license.workspace = true

[lib]
name = "tchess_lib"
crate-type = ["staticlib", "cdylib", "rlib"]

[build-dependencies]
tauri-build = { version = "2", features = [] }

[dependencies]
tauri = { version = "2", features = [] }
tauri-plugin-single-instance = "2"
serde = { workspace = true }
serde_json = { workspace = true }
xq-core = { path = "../crates/xq-core" }
```

`src-tauri/build.rs`:

```rust
fn main() {
    tauri_build::build()
}
```

`src-tauri/src/main.rs`:

```rust
// 发布版不弹出控制台窗口
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tchess_lib::run()
}
```

`src-tauri/src/lib.rs`:

```rust
#[tauri::command]
fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            use tauri::Manager;
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .invoke_handler(tauri::generate_handler![app_version])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

`src-tauri/tauri.conf.json`:

```json
{
  "$schema": "https://schema.tauri.app/config/2",
  "productName": "TCHESS",
  "version": "3.0.0-alpha.1",
  "identifier": "com.sojourners.chess",
  "build": {
    "beforeDevCommand": "npm run dev",
    "devUrl": "http://localhost:1420",
    "beforeBuildCommand": "npm run build",
    "frontendDist": "../dist"
  },
  "app": {
    "windows": [
      {
        "label": "main",
        "title": "TCHESS",
        "width": 1280,
        "height": 860,
        "minWidth": 960,
        "minHeight": 640,
        "center": true
      }
    ],
    "security": { "csp": null }
  },
  "bundle": {
    "active": true,
    "targets": ["nsis"],
    "icon": [
      "icons/32x32.png",
      "icons/128x128.png",
      "icons/128x128@2x.png",
      "icons/icon.ico"
    ]
  }
}
```

`src-tauri/capabilities/default.json`:

```json
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "default",
  "description": "主窗口默认能力",
  "windows": ["main"],
  "permissions": ["core:default"]
}
```

- [ ] **Step 5: 生成应用图标**

Run: `npx tauri icon src/main/resources/image/icon.png -o src-tauri/icons`
Expected: `src-tauri/icons/` 生成 `32x32.png`、`128x128.png`、`128x128@2x.png`、`icon.ico` 等一整套文件。

- [ ] **Step 6: 验证 Rust 侧编译**

Run: `cargo check --workspace`
Expected: 编译通过（首次需下载 Tauri 依赖，耗时数分钟）；警告应为空或可解释。

Run: `cargo test -p xq-core`
Expected: 2 passed。

- [ ] **Step 7: 验证完整应用可构建（不打包安装器）**

Run: `npx tauri build --debug --no-bundle`
Expected: `target/debug/tchess.exe` 生成；无配置错误。
（如遇 WebView2 相关链接错误，确认已安装 Microsoft Edge WebView2 Runtime 后再试。）

- [ ] **Step 8: 提示作者提交**

```bash
git add Cargo.toml Cargo.lock crates/ src-tauri/ web/src/App.vue
git commit -m "feat(shell): add Cargo workspace, xq-core crate and Tauri 2 shell"
```

---

### Task 3: CI 工作流与开发说明

**Files:**
- Create: `.github/workflows/desktop.yml`
- Create: `docs/dev-setup.md`
- Modify: `Cargo.toml`（无变化则跳过）

**Interfaces:**
- Consumes: Task 1/2 的 scripts 与 workspace 结构。
- Produces: PR/push 自动执行 `npm ci` → `npm run build` → `cargo check --workspace` → `cargo test -p xq-core` → `tauri build --debug --no-bundle` 的 Windows CI；`docs/dev-setup.md` 供协作者按图索骥。

- [ ] **Step 1: 创建 `.github/workflows/desktop.yml`**

```yaml
name: desktop

on:
  push:
    branches: [master, "tauri/**"]
    paths:
      - "web/**"
      - "crates/**"
      - "src-tauri/**"
      - "package.json"
      - "package-lock.json"
      - "Cargo.toml"
      - "Cargo.lock"
      - "vite.config.ts"
      - "tsconfig.json"
      - ".github/workflows/desktop.yml"
  pull_request:
    paths:
      - "web/**"
      - "crates/**"
      - "src-tauri/**"
      - "package.json"
      - "package-lock.json"
      - "Cargo.toml"
      - "Cargo.lock"
      - "vite.config.ts"
      - "tsconfig.json"
      - ".github/workflows/desktop.yml"

jobs:
  windows-check:
    runs-on: windows-latest
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: npm

      - uses: dtolnay/rust-toolchain@stable

      - name: Install npm dependencies
        run: npm ci

      - name: Type-check & build frontend
        run: npm run build

      - name: Check Rust workspace
        run: cargo check --workspace

      - name: Run xq-core tests
        run: cargo test -p xq-core

      - name: Build Tauri app (debug, no bundle)
        run: npx tauri build --debug --no-bundle
```

- [ ] **Step 2: 创建 `docs/dev-setup.md`**

````markdown
# 开发环境与常用命令（Tauri 迁移线）

## 前置条件

- Node ≥ 24 与 npm
- Rust stable（`x86_64-pc-windows-msvc` 工具链）+ MSVC Build Tools
- Microsoft Edge WebView2 Runtime（Win10 1803+ 一般已内置）

## 常用命令（均在仓库根目录执行）

```bash
npm install                 # 首次安装前端依赖
npm run dev                 # 只跑前端（浏览器调试，无 Tauri 后端命令）
npm run tauri dev           # 启动完整 Tauri 应用（开发模式）
npm run build               # 前端类型检查 + 构建到 dist/
cargo test -p xq-core       # 规则内核单测
cargo check --workspace     # 全工作区编译检查
npx tauri build --debug --no-bundle   # 构建调试版 exe（不打安装器）
```

## 目录约定

- `web/`：Vue 3 前端（`src/` 为前端源码根，与 Java 的 `src/main/java` 互不影响）
- `crates/xq-core` 等：Rust 领域库（M1 起填充规则、格式、引擎模块）
- `src-tauri/`：Tauri 薄壳（命令、事件、状态、配置）
- `src/main/java`：JavaFX 2.x 源码，冻结维护，不在迁移中修改
````

- [ ] **Step 3: 本地复演 CI 关键步骤（不推送）**

Run: `npm run build && cargo check --workspace && cargo test -p xq-core`
Expected: 全部通过（与 Task 1/2 的验证结果一致）。

- [ ] **Step 4: 提示作者提交**

```bash
git add .github/workflows/desktop.yml docs/dev-setup.md
git commit -m "ci: add Windows desktop workflow and dev setup docs"
```

---

## M0 完成标准

- `npm run build`、`cargo check --workspace`、`cargo test -p xq-core`、`npx tauri build --debug --no-bundle` 全部通过。
- `npm run tauri dev` 能拉起 TCHESS 窗口，显示版本号（来自 `app_version` 命令）。
- 新目录结构不影响既有 Java 构建（`pom.xml` 未改动）。
- 作者已在 `tauri/v3` 分支提交全部变更。

## 后续（M1，另行细化）

- `crates/xq-core`：移植 `board`（初始化/FEN 互转/校验）、`moves`（走法合法性/将军/绝杀/着法列表）、`notation`（中文记谱）——以 Java 源码为唯一语义基准。
- Java 差分 fixtures：用带 JavaFX 插件的 Maven profile 运行 `FixtureGen`（新增 `com.sojourners.chess.FixtureGen`，`Application` 子类，导出局面/着法/记谱 JSON），Rust 侧以 `include_str!` 对拍。
- 前端：`services/ipc.ts` 类型化封装、`stores/session.ts` 对局状态、`ChessBoardCanvas.vue`（Canvas 2D，移植 `BaseBoardRender` 的绘制参数）、局面编辑与 FEN 复制粘贴。
