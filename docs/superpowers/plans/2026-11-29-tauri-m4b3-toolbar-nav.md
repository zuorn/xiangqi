# M4b3 界面重构：工具栏 / 导航条 / 引擎双侧 实现记录

> **执行记录：** 2026-11-29 完成；`cargo test --workspace` 94 项（93 通过 + 1 忽略），`npm run build` 绿，`npm run tauri dev` 启动无运行时错误；内置浏览器 + IPC 桩核对布局与双侧开关。

**目标：** 参考 xiangqiai.com 的桌面布局重整界面：顶部功能工具栏、棋盘下方导航条、引擎可同时执红执黑。

**范围：** 工具栏/导航条/双侧开关与窗口尺寸；不含菜单、换着、翻转、编辑等未实现功能，不含真实引擎自对弈人工核对。

**依赖：** M2b 自动对弈、M4b1 回放、M4b2a 保存。

## 全局约束

- `src/main/java` 与 `pom.xml` 只读；工具按钮容器根元素 class 精确为 `tool-buttons-container tool-buttons-container--labels`。
- 不执行 git commit / push。

---

## Task 1：引擎双侧开关（状态层）

**Files:**
- Modify: `web/src/stores/game.ts`、`web/src/components/BookPanel.vue`

- [x] `SessionSnapshot` 与 state：`engineSide` → `engineRed` / `engineBlack`；getter `autoPlaying`、`enginePlays(side)`。
- [x] `toggleEngineSide(side)` 独立翻转；转到的侧执子时若无搜索则触发，否则保留进行中的搜索；不执子则停止并复位消息；`stopAutoPlay` 清两侧。
- [x] `load`/`loadReplay`/`snapshotSession`/`restoreSession`/`play`/`clickCell`/`maybeTriggerEngineMove`/`onEngineBestMove` 全部改用新 getter。
- [x] `BookPanel` 双击库着法的拦截改用 `enginePlays`。

## Task 2：顶部工具栏

**Files:**
- Create: `web/src/components/ToolBar.vue`
- Modify: `web/src/App.vue`

- [x] 根元素 `<div class="tool-buttons-container tool-buttons-container--labels">`；按钮 `.tool-btn-outer`（内联 stroke SVG + 文字）。
- [x] 新局（关闭棋谱并重开）、导入（PGN 对话框）、保存/另存为（空历史或浏览中禁用，自动补 `.pgn`）。
- [x] 引擎执红/执黑（`active` = 对应开关；无引擎或浏览中禁用）、分析（`active` = analyzing；自动对弈时禁用）、立即出着（等待 bestmove 时可用）。
- [x] `App.vue` 头部仅保留标题与状态，工具栏置于头部与主体之间。

## Task 3：导航条

**Files:**
- Create: `web/src/components/NavBar.vue`
- Modify: `web/src/App.vue`、`web/src/styles/base.css`

- [x] 棋盘下方 34px 导航条：标签「当前对局 · 共 N 步」/「开始 · 共 N 步」/「第 X / Y 步」。
- [x] 首/上/下/末按钮调用 `manual.first/prev/next/last`；未打开棋谱或到达边界禁用。
- [x] `.board-col` 纵向排列棋盘与导航条；`.game-body` 改为顶部对齐；删除 `.restart` 样式。

## Task 4：面板收敛与窗口尺寸

**Files:**
- Modify: `web/src/components/EnginePanel.vue`、`web/src/components/ManualPanel.vue`、`src-tauri/tauri.conf.json`

- [x] EnginePanel 移除执红/执黑/立即走子/分析按钮与样式，思考与路数合并一行（可换行）。
- [x] ManualPanel 移除打开/保存按钮、首末控制与计数，保留关闭、两列着法表与状态行。
- [x] 窗口默认高度 860 → 960，最小高度 780 → 900。

## 验证

- [x] `cargo test --workspace`：94 项（93 通过 + 1 忽略），全绿。
- [x] `npm run build`（vue-tsc + vite）通过。
- [x] `npm run tauri dev` 启动无运行时错误；清理 vite/cargo/tchess 残留进程，端口 1420 释放。
- [x] 内置浏览器 + IPC 桩：工具栏按钮与图标、棋盘、导航条、右侧面板布局正常；同时开启引擎执红/执黑后两个按钮同时高亮，状态「引擎思考中…」。
- [ ] 人工核对：真实引擎自对弈（双侧开启）、工具栏保存/导入与导航条回放在完整窗口下的表现（待项目所有者）。
