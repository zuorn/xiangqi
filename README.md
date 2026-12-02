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
npm run pack
```

## 许可证

GPL-3.0-only，详见 [LICENSE](LICENSE)。
