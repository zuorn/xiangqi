# RCHESS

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
