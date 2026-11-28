# M2c 比分图（侧栏实时局势图）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 每步局面评分实时采集并在侧栏底部以 Canvas 曲线展示，口径与 Java 版「局势图」一致。

**Architecture:** 纯前端复用 `engine://info`：engine store 在每次搜索时记录「局面序号 + 行棋方」，rank-1 info 到达时换算为红方视角分数（将杀按 Java 口径 `±(30000−步数)`），经模块级回调写入 game store 的 `scores`（与 `history` 对齐，初始局面为 0 号点）。`ScoreChart.vue` 按 Java `ScoreScale` 三段坐标绘制 Canvas 折线，悬停显示步数与分数。

**Tech Stack:** Vue 3 + Pinia + Canvas 2D（无新增依赖、无后端改动）。

**Spec:** `docs/superpowers/specs/2026-11-29-tauri-migration-design.md`；Java 参照 `Controller.initLineChart/refreshLineChart`、`ChessManualHandle.setScore/getScoreList`、`util/ScoreScale.java`、`ThinkData.generate`。

## Global Constraints

- 评分口径与 Java 一致：红方视角（黑方走棋取反）；将杀 `s = (±30000) − mate步数`；仅 rank-1（`multipv` 缺失视为 1）。
- Y 轴分段映射复刻 `ScoreScale`：±333 → 1、±900 → 2、±9999 → 3；刻度标签 −9999/−900/−333/0/333/900/9999；无 X 刻度（同 Java）。
- 无评分局面跳过（Java 只连非空点）；重开清空曲线。
- 不修改 `src/main/java`、`pom.xml`；AI 不执行 git commit / push。

---

### Task 1: 评分采集

**Files:**
- Modify: `web/src/stores/engine.ts`、`web/src/stores/game.ts`、`web/src/components/EnginePanel.vue`

**Interfaces:**
- `SearchContext { ply: number; redToMove: boolean }`；`start/move/onPositionChanged` 增加可选 ctx，applyInfo 在 `analyzing` 且 rank-1 时回调 `setEngineScoreHandler`。
- game store：`scores: (number|null)[]`（load 重置为 `[null]`，每走一步 push null）；`setScore(ply, score)`。

- [x] Step 1: 实现 store 采集与回调注册。
- [x] Step 2: `npm run build` 通过。

### Task 2: 曲线组件与布局

**Files:**
- Create: `web/src/components/ScoreChart.vue`
- Modify: `web/src/App.vue`、`web/src/styles/base.css`、`web/src/components/EnginePanel.vue`（面板改 flex 填充）

**内容：** 侧栏底部 320×176 卡片；Canvas（DPR 适配、ResizeObserver 重绘）；水平网格 + 左侧刻度；1px 折线（JavaFX 默认系列色 #f3622d）+ 圆点 + 末点高亮；悬停提示「第 N 步 / 初始局面 + 分数」；空状态提示。

- [x] Step 1: 实现组件与布局。
- [x] Step 2: `npm run build` 通过。

### Task 3: 真机验证

- [x] 分析开启：首个 info 后 `scores[0]` 与面板第 1 路分数一致（红先无需取反）。
- [x] 黑方走棋局面：`scores[n]` 为引擎分数取反（红方视角）。
- [x] 人走一步新增点；引擎对弈多回合点数 = history+1；曲线实时刷新（截图核对）。
- [x] 重新开始清空；关闭应用无残留进程；`cargo test --workspace`、`npm run build`；勾选 `TODO.md` M2c。

## 验收

- 曲线与引擎第 1 路分数一致（红方视角），走子实时更新；分段坐标与 Java 版一致。

## 验证记录 2026-11-29

- 分析开局：`scores[0] = 14`，与面板第 1 路 0.14 一致（红先不取反）。
- 黑方走棋：引擎报 +3，`scores` 记录 −3，取反正确。
- 引擎对弈（Pikafish 800ms/步）：`scores = [14, −1, null, −2, null]`，仅引擎搜索过的局面有点，曲线实时刷新。
- 坐标映射：注入 [9999, 900, 333, 0, −333, −900, −9999] 截图核对，各点落在对应网格线（±333→1、±900→2、±9999→3），恢复真实数据后重绘正常（m2c-scale.png）。
- 悬停：提示「第 3 步 / 分数: 0」，与第 3 点一致（m2c-tip.png）。
- 重新开始：`scores = [null]`；恢复分析后重新填充（`scores[0] = 11`）。
- 关闭应用：优雅退出，无 pikafish 残留进程。
- 门槛：`cargo test --workspace` 46 通过 + 1 忽略；`npm run build` 通过。
- 未执行 git commit / push（由项目所有者提交）。
