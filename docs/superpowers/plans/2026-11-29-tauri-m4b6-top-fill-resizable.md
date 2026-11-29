# M4b6 棋盘贴顶 / 局势图自适应 / 纵向可调 实现记录

> **执行记录：** 2026-11-29 完成；`npm run build` 绿；内置浏览器 + IPC 桩（1146×987）核对布局关系与三处纵向拖拽、钳制、持久化；真实窗口手感留待项目所有者核对。

**目标：** 修正高窗口下棋盘悬空与尺寸偏小：棋盘紧贴工具栏、局势图填满窗口剩余高度、局势图与右侧面板高度均可手动调整，空白优先留在局势图下方。

**范围：** 仅布局与交互尺寸；不含新功能。

**依赖：** M4b4 自适应布局、M4b5 导航条贴边与侧栏拖宽。

## 全局约束

- `src/main/java` 与 `pom.xml` 只读。
- 不执行 git commit / push。

---

## Task 1：棋盘贴顶与尺寸

**Files:**
- Modify: `web/src/components/ChessBoardCanvas.vue`、`web/src/styles/base.css`

- [x] `fit()` 可用高度 = 列高 − 导航条 − 分隔条 − 3×6px 间隙 − `--chart-h` 预留；`.board-area` 显式高度收缩包裹画布，顶部对齐。
- [x] 缩放上限由 1 提升到 2；后备缓冲按 `W×scale×dpr × H×scale×dpr` 重建，`draw()` 用 `setTransform(dpr×viewScale, …)` 保证清晰。
- [x] `ResizeObserver` 同时观察 `.board-col` 与 `.score-chart`（拖拽/剩余高度变化都会重算）。

## Task 2：局势图自适应 + 可拖动

**Files:**
- Modify: `web/src/App.vue`、`web/src/components/ScoreChart.vue`、`web/src/styles/base.css`

- [x] 默认 `.score-chart { flex: 1 1 80px; min-height: 80px; }`，填满窗口剩余高度；棋盘到缩放上限后空白留在局势图下方。
- [x] 导航条与局势图之间新增 `.chart-splitter`（横向 6px），上拖增高；钳制 80 ～ 列高−240。
- [x] 手动高度写入内联 `flex: 0 0 auto; height`，`--chart-h` 同值传给 `fit()`；持久化 `localStorage["ui.chartHeight"]`。

## Task 3：右侧面板纵向可调

**Files:**
- Modify: `web/src/App.vue`、`web/src/components/BookPanel.vue`、`web/src/components/ManualPanel.vue`、`web/src/styles/base.css`

- [x] 引擎/棋谱之间、棋谱/开局库之间各一条横向分隔条（棋谱展开时第二条随开局库隐藏）；下拖增高，引擎 ≥200、棋谱 ≥120，上限按侧栏剩余空间夹取。
- [x] 开局库改为 `flex: 1 1 200px; min-height: 140px` 吸收剩余；持久化 `ui.engineHeight` / `ui.manualHeight`。
- [x] 手动高度时棋谱面板注入 `--manual-list-max: none`，解除列表 168px 上限；`body.resizing-row` 强制行拖拽光标。

## 验证

- [x] `npm run build`（vue-tsc + vite）通过。
- [x] 内置浏览器 + IPC 桩：棋盘顶 = 工具栏下 8px（shell gap）、导航条距棋盘 6px、局势图底 = 窗口底。
- [x] 局势图拖拽 80→280，钳制 80/630（列高−240），刷新恢复 280；引擎 336→456、棋谱 67→147，刷新均恢复；控制台无错误。
- [x] 清空测试存储后默认布局正常（宽度受限时局势图自动增高到 112，填满剩余空间）。
- [ ] 人工核对：真实窗口（含最小 980×720 与大窗口）棋盘贴顶效果、三处拖拽手感与刷新恢复。
