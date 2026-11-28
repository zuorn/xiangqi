# M2b 自动对弈与思考设置实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 引擎可执红或执黑自动走子；思考模式支持固定时间/固定深度/固定节点/无限思考，并支持「立即走子」；人机对弈可完整进行。

**Architecture:** 复用 M2a 的引擎会话与事件流：Rust `engine_analyze` 增加 go 参数（model/value），并用 `searching/suppress_bestmove` 原子标志避免「stop 旧搜索产生的 bestmove」被误当作新搜索的结果；前端 game store 持有 `engineSide` 编排轮次，engine store 在 `bestmove` 事件时回调并落子；走子仍走 `play_move`，规则校验只有一处。

**Tech Stack:** Rust std atomics；Vue 3 + Pinia。

**Spec:** `docs/superpowers/specs/2026-11-29-tauri-migration-design.md`；里程碑见 `TODO.md`。

## Global Constraints

- 思考模式对齐 Java `AnalysisModel`：FIXED_TIME（movetime，默认 5000ms）/ FIXED_STEPS（depth）/ FIXED_NODES（nodes）/ INFINITE。
- 引擎 bestmove 不直接改棋盘，必须经 `play_move` 校验后落子。
- 不修改 `src/main/java`、`pom.xml`；AI 不执行 git commit / push。
- M2b 不含比分图（留 M2c）与开局库（M3）。

---

### Task 1: Rust go 参数与 bestmove 抑制

**Files:**
- Modify: `src-tauri/src/engine.rs`

**Interfaces:**
- `engine_analyze(fen, moves, model: Option<String>, value: Option<u64>)`：model ∈ `time|depth|nodes|infinite`（缺省 infinite）。
- `go_command(model, value) -> String`：time→`go movetime v`(10..600000)，depth→`go depth v`(1..99)，nodes→`go nodes v`(100..1e8)，其余 `go infinite`。
- `EngineManager` 增加 `searching: Arc<AtomicBool>`、`suppress_bestmove: Arc<AtomicBool>`：
  - 新搜索前若 `searching.swap(false)` 为真 → 置 `suppress` 并先发 `stop`；
  - 转发线程收到 bestmove：消费 `suppress`，`searching=false`，被抑制则该条不发送事件。
- 单测：go_command 四种模式 + 边界 clamp。

- [x] Step 1: 实现并补单测。
- [x] Step 2: `cargo test --workspace` 通过。

### Task 2: 前端对弈编排

**Files:**
- Modify: `web/src/services/engine.ts`（analyze 增加 model/value）
- Modify: `web/src/stores/engine.ts`（`move/moveNow/awaitingMove/playModel/playValue`，bestmove 回调）
- Modify: `web/src/stores/game.ts`（`engineSide`、轮次触发、棋盘锁定、重新开始联动）

**行为：**
- `setEngineSide('red'|'black')` 再点同侧取消；设置后取消分析并立即触发；走子后若轮到引擎方自动请求。
- 轮引擎方时禁止手动走子；`bestmove` 经 `play_move` 落子，非法/空则忽略。
- `moveNow()` 仅在等待 bestmove 时可用；分析模式的「停止分析」不受影响。

- [x] Step 1: 实现服务/store/编排。
- [x] Step 2: `npm run build` 通过。

### Task 3: 面板 UI

**Files:**
- Modify: `web/src/components/EnginePanel.vue`、`web/src/styles/base.css`

**内容：** 「引擎执红 / 引擎执黑 / 立即走子」按钮（对弈中高亮）；思考模式下拉 + 数值输入（无限时隐藏）；对弈中禁用「开始分析」；切换/删除引擎后如轮到引擎立即续走。

- [x] Step 1: 实现 UI 与样式。
- [x] Step 2: 构建通过。

### Task 4: 真机验证

- [x] Pikafish 执红（固定时间 800ms）：自动落子；人走黑后自动应招，连续多回合无死锁。
- [x] 无限思考 + 立即走子：等待无落子，点击后落子。
- [x] 取消对弈后不再自动走子；恢复分析正常。
- [x] 关闭应用无残留进程；`cargo test --workspace`、`npm run build` 全绿；勾选 `TODO.md` M2b。

## 验收

- 人机可连续对弈（引擎红/黑均可），四种思考模式生效，无限模式靠「立即走子」出手。
- 停止/取消/退出无残留进程与卡死。

## 验证记录 2026-11-29

- `cargo test --workspace` 全绿（新增 2 个 go_command 单测，共 9 tchess + 23 core + 2 差分 + 7 protocol + 5 session）。
- `npm run build` 通过。
- Pikafish 真机：固定时间 800ms 执红自动走 `g3g4` 并持续应招；固定深度 2、固定节点 20000 均落子；一局随机着法对弈中引擎将死对手（红方胜）。
- 无限思考：等待 1.5s 不落子（2 路箭头正常），「立即走子」后 `e2e5` 落子。
- 轮引擎时棋盘点击被锁定；停手后手动可走；分析→对弈切换（stop 旧搜索）未出现串招；停止分析后恢复。
- 优雅关闭：`tchess.exe` 退出后 `pikafish-avx2.exe` 无残留。
- 实现要点（与计划补充）：抑制标志只在收到被 stop 产生的 bestmove 时消费；被抑制的 bestmove 不清 `searching`，避免连续换局面时停止清理误伤新搜索。
