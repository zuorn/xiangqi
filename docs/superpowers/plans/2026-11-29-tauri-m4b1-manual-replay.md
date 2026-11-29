# M4b1 棋谱打开与回放实现计划

> **执行记录：** 2026-11-29 全部完成；`cargo test --workspace` 86 项（85 通过 + 1 忽略），`npm run build` 绿，`npm run tauri dev` 启动无运行时错误。

**目标：** 只读打开 PGN 并回放主链：侧栏列表可点击/步进，棋盘与引擎分析同步到当前步。

**范围：** 打开、主链列表、回放；不含记谱、保存、自动保存、分支树与备注编辑。

**依赖：** M4a 的 `xq-formats::manual`（PGN 解析、翻译、`read_pgn`）。

## 全局约束

- `src/main/java` 与 `pom.xml` 只读；规则/记谱仅存在于 `xq-core`。
- 回放期间棋盘只读，自动对弈关闭；不得污染普通对局的引擎/比分状态。
- 不执行 git commit / push。

---

## Task 1：后端 `manual_open` / `manual_position`

**Files:**
- Create: `src-tauri/src/manual.rs`
- Modify: `src-tauri/src/lib.rs`（注册模块与命令）
- Modify: `src-tauri/src/commands.rs`（`GameState` 增加 `from_grid`，字段 crate 可见）

- [x] `manual_open(path)`：`read_pgn` 后沿 `children[next]` 展平主链，返回元数据、FEN 与节点（id/score/mv/cn/remark）；任一主链节点缺 `mv` 或坐标非法返回 `unparsed_moves`。
- [x] `manual_position(fen, moves)`：从 FEN 起按序 `try_move` 回放，返回 `GameState`；`bad_fen` / `bad_move` / `illegal` / `self_check` 原样上报。
- [x] 5 项单元测试：cn-utf8 主链与备注、BOM 文件拒绝、初始 FEN 单步、黑先 FEN 回放、非法着法与送将。

## Task 2：前端服务、store 与回放动作

**Files:**
- Create: `web/src/services/manual.ts`、`web/src/stores/manual.ts`
- Modify: `web/src/stores/game.ts`

- [x] `manualIpc.open/position` 类型化封装（`ManualView`/`ManualNode`）。
- [x] `game` store：`replayMode` 状态；`loadReplay(fen, moves)` 停自动对弈、重置历史/比分、恢复分析到当前局面；`exitReplay()`；`clickCell`/`play`/`setEngineSide` 在回放中拒绝。
- [x] `manual` store：`openFile`、`jump`、首/上/下/末、`close`；错误中文化；回放失败不移动高亮；打开失败保留原棋谱。

## Task 3：棋谱面板与 App 集成

**Files:**
- Create: `web/src/components/ManualPanel.vue`
- Modify: `web/src/App.vue`

- [x] 面板：打开…/关闭、文件名与元数据、步号+中文+备注列表、当前步高亮与自动滚动、步数计数、错误/提示。
- [x] 侧栏顺序：引擎 → 棋谱 → 开局库（回放时收起）→ 局势图；「重新开始」退出回放并重置。

## 验证

- [x] `cargo test --workspace`：`tchess` 18 项（含新增 5 项）全绿，其余 crate 全绿。
- [x] `npm run build`（vue-tsc + vite）通过。
- [x] `npm run tauri dev` 启动窗口无运行时错误；退出后无残留进程。
- [ ] 人工核对：在真实窗口打开 `crates/xq-formats/tests/fixtures/manual/` 下 cn-utf8、cn-gbk、iccs、digits、mirror-fen 并逐节点回放（待项目所有者）。
