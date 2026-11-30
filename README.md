# RCHESS

一个**现代化界面**的中国象棋软件。

## 功能

- 棋盘对弈与走子交互，支持悔棋、翻转、复盘
- 接入象棋引擎实时分析，显示局面评分与评分曲线
- 引擎自动对弈 / 循环自战
- 载入 PGN 等棋谱文件，按步子回放
- 云库、大师谱

## 技术栈

Tauri 2 + Vue 3 + TypeScript

```bash
npm install
npm run tauri dev
```

## 版本与发布

版本号只维护在仓库根的 `VERSION` 文件里（形如 `3.0.0-alpha.2`，可带 `v` 前缀）。

1. 改 `VERSION` 里的版本号并推送到 `main`；
2. `version-release` 工作流自动构建安装版 / 便携版，并发布 Release，tag 为 `v<版本号>`；
3. 若该 tag 已存在则跳过，避免重复发版（想补发资产可在 Actions 手动触发 `release`）。

版本号含 `alpha` / `beta` / `rc` 时自动标记为 pre-release。构建时会把 `VERSION` 写进
`tauri.conf.json`，所以安装包文件名、应用内版本号都跟着 `VERSION` 走。

## 许可证

GPL-3.0-only，详见 [LICENSE](LICENSE)。
