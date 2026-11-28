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

## 分支约定

- `master`：JavaFX 2.x 维护线
- `tauri/v3`：Tauri 迁移开发线（当前）
