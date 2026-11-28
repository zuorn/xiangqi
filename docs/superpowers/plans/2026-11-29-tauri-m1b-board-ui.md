# M1b 棋盘界面与命令层实现计划（可玩的人人对弈）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Tauri 窗口中显示标准开局棋盘，支持红黑双方点选走子、非法着法拒绝、送将拒绝、将军/胜负提示、上一步高亮与重新开始。

**Architecture:** Rust 侧保持无状态：命令进 FEN、出局面/走子结果，规则全部复用差分验证过的 `xq-core`。前端 Pinia store 持有会话（FEN/选中格/上一步），`ChessBoardCanvas.vue` 按 Java `BaseBoardRender`/`DefaultBoardRender` 的布局与绘制公式移植到 Canvas 2D。素材复用 Java 资源：`BOARD.JPG` 底图 + `chessman.ttf` 棋子字体。

**Tech Stack:** Tauri 2 命令 + serde；Vue 3 + Pinia + TS；Canvas 2D。

**Spec:** `docs/superpowers/specs/2026-11-29-tauri-migration-design.md`

## Global Constraints

- 规则语义以 `xq-core` 为准，前端不复制任何规则逻辑。
- 只新增文件；不修改 `src/main/java` 与 `pom.xml`；素材拷贝到 `web/public/`。
- AI 不执行 git commit / push，作者本人提交。
- 坐标约定：`Point { x: 列 0..8, y: 行 0..9 }`；行 0 在上；引擎着法 `a0a1`。
- 绘制公式照抄 Java：`padding = piece/6`、`pos = padding + piece/2`，画布 `2p+9·piece × 2p+10·piece`。
- M1b 不做：音效、翻转、多 PV 提示、棋盘缩放/自适应、引擎。

---

### Task 1: Tauri 命令层（new_game / play_move）

**Files:**
- Create: `src-tauri/src/commands.rs`
- Modify: `src-tauri/src/lib.rs`

**Interfaces (Produces):**
- `#[tauri::command] new_game(fen: Option<String>) -> Result<GameState, String>`
- `#[tauri::command] play_move(fen: String, mv: String) -> Result<MoveResult, String>`
- `GameState { fen, red_go, rows: [String; 10] }`、`MoveResult { ..GameState, captured: Option<char>, check, mate }`（serde camelCase）
- 错误码字符串：`bad_fen` / `bad_move` / `illegal` / `self_check`

**行为：**
- `new_game`：缺省用 `INIT_FEN`；解析失败返回 `bad_fen`；`red_go` 取 FEN 第二字段（缺省 true）。
- `play_move`：解析 FEN；按 FEN 行棋方校验 `from` 棋子颜色；`try_move` 走子并翻转行棋方；返回新 FEN（含 `w/b`）、rows、`captured`、`check`、`mate`。

- [x] Step 1: 写测试（开局 rows/FEN、h2e2 翻转、非行棋方棋子 `illegal`、送将 `self_check`、吃子 `captured`、绝杀 `mate`）。
- [x] Step 2: 实现命令并注册到 `invoke_handler`。
- [x] Step 3: `cargo test -p tchess` 全绿。

### Task 2: 前端素材与字体

**Files:**
- Create: `web/public/assets/board.jpg`（拷自 `src/main/resources/image/BOARD.JPG`）
- Create: `web/public/assets/chessman.ttf`（拷自 `src/main/resources/font/chessman.ttf`）

- [x] Step 1: 拷贝两个素材。
- [x] Step 2: `npm run dev` 后浏览器可访问 `/assets/board.jpg` 与 `/assets/chessman.ttf`。

### Task 3: IPC 服务与 Pinia store

**Files:**
- Create: `web/src/services/ipc.ts`
- Create: `web/src/stores/game.ts`

**Interfaces (Produces):**
- `ipc.newGame(fen?)`、`ipc.playMove(fen, mv)`；类型 `GameState`、`MoveResult`。
- store：`state { fen, rows, redGo, selected, lastStep, message, gameOver, ready, error }`；`actions.load()`、`clickCell(x, y)`、`restart()`；getters 无需。

**行为（点击状态机，对应 Java `mouseClick`）：**
- 已有选中：点同色子 → 换选；点其它 → `playMove`，成功则更新局面并清选中；`illegal` 静默保留选中；`self_check` 提示「不可送将」。
- 无选中：点行棋方的子 → 选中；点空格/对方子忽略。
- 走子后：`mate` → 「红方胜/黑方胜」并锁定；`check` → 「将军！」；否则「红方走棋/黑方走棋」。

- [x] Step 1: 实现 ipc.ts 与 game.ts。

### Task 4: ChessBoardCanvas 组件

**Files:**
- Create: `web/src/components/ChessBoardCanvas.vue`

**Props:** `rows: string[]`、`selected: Point|null`、`lastStep: {from,to}|null`；**Emits:** `cell-click(x, y)`。
**固定尺寸：** `piece = 72`（BIG_BOARD），画布逻辑尺寸 `672 × 744`，按 `devicePixelRatio` 缩放背景缓冲。

**绘制顺序（照抄 Java）：**
1. 底图铺满；2. 棋盘线（外框 `piece/40` alpha .75、内框 `piece/80`、横线 1..8、竖线 1..7 分上下半、九宫斜线、炮兵位星标）；3. 楚河汉界（`piece/2.5` 字号、alpha .55）；4. 上一步角标 `#bf242a`、选中角标 `#0000FF`（`len=piece/1.08`、线宽 `piece/25`）；5. 棋子（白底圆 `r=(piece-piece/10)/2`、外圈 `piece/16`、内圈 `piece/32` 内缩 `bw*1.8`、字色红 `#AD1A02` 黑 `#167B7F`、字号 `piece/2`，文本基线照抄 Java：`x-fs/2`, `y+fs/2-fs/5.5`）。

**点击换算：** `x=(clientX-left)·(W/rect.width)`，`col=floor((x-padding)/piece)`，越界忽略。

- [x] Step 1: 实现渲染与点击，字体/底图加载完成后重绘。

### Task 5: App 装配

**Files:**
- Modify: `web/src/App.vue`
- Modify: `web/src/styles/base.css`

**行为：** 顶部标题 + 状态文案 + 「重新开始」按钮；棋盘居中；挂载时 `store.load()`；非 Tauri 环境显示提示。

- [x] Step 1: 实现并调整样式。

### Task 6: 验证

- [x] Step 1: `cargo test --workspace`、`npm run build`（含 vue-tsc）。
- [x] Step 2: 启动 `npm run tauri dev`，截图确认棋盘渲染。
- [x] Step 3: 用 WebView2 CDP（`--remote-debugging-port`）派发点击，验证选中、走子、非法拒绝、将军/绝杀文案与上一步高亮。

## 验收

- 窗口打开即标准开局棋盘（底图、线、河界、32 子）。
- 红黑可交替走子；点对方棋子不能选；非法着法无效；送将拒绝；绝杀后锁盘并显示胜方。
- `cargo test --workspace`、`npm run build` 全绿。
