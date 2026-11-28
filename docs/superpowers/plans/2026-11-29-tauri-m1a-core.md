# M1a 规则内核移植实现计划（xq-core + Java 差分 fixtures）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 Java 版规则内核（棋盘/FEN/走法/将军/绝杀/中文记谱）完整移植到 `crates/xq-core`，并用现有 Java 代码生成的差分 fixtures 证明行为一致。

**Architecture:** `xq-core` 拆 `board`（棋盘与 FEN）、`moves`（走法判定与局面演化）、`notation`（中文记谱）三个模块，全部纯函数、无 IO。`tools/fixture-gen/FixtureGen.java` 运行现有 Java 类导出局面/着法/记谱 JSON，Rust 集成测试回放对拍。Java 源码是语义唯一权威：`XiangqiUtils.java`、`ChessBoard.java`。

**Tech Stack:** Rust 2021 + serde/serde_json；Java 21（`C:\Users\zuorn\.jdks\ms-21.0.10`）+ Maven 3.8.6（`D:\tools\apache-maven-3.8.6`）+ 项目既有依赖。

**Spec:** `docs/superpowers/specs/2026-11-29-tauri-migration-design.md`

## Global Constraints

- 语义必须与 Java 完全一致；以差分 fixtures 全绿为验收，不自行"修正" Java 的规则怪癖。
- 只新增 `tools/` 下的生成器，不修改 `src/main/java` 既有文件、不改 `pom.xml`。
- AI 不执行 git commit / push，作者本人提交。
- 坐标约定：`Point { x: 列 0..8, y: 行 0..9 }`，`grid[row][col]`；行 0 在上（黑底线）。
- 引擎着法格式：4 字符，如 `h2e2` = `(列字母)(9-行)`。
- 棋盘：`type Grid = [[char; 9]; 10]`，红大写黑小写，空格 `' '`。

---

### Task 1: board 模块（棋盘初始化、FEN 互转、局面校验）

**Files:**
- Modify: `crates/xq-core/src/lib.rs`
- Create: `crates/xq-core/src/board.rs`

**Interfaces (Produces):**
- `pub type Grid = [[char; 9]; 10];`
- `pub struct Point { pub x: i32, pub y: i32 }` / `pub struct Step { pub start: Point, pub end: Point }`（均 `Copy` + serde）
- `pub fn is_red(c: char) -> bool`、`pub fn in_bounds(p: Point) -> bool`
- `pub fn init_board() -> Grid`
- `pub fn validate_board(grid: &Grid) -> bool`
- `pub fn is_reverse(fen: &str) -> bool`
- `pub fn fen_to_board(fen: &str) -> Option<Grid>`（Java 版静默吞异常、可能返回半截棋盘；Rust 版对格式错误返回 `None`，合法输入行为一致）
- `pub fn board_to_fen(grid: &Grid, red_go: Option<bool>) -> String`
- `pub const INIT_FEN`（从 `lib.rs` 迁至 `board.rs` 并重导出）

**Java 参考：** `XiangqiUtils.isReverse` (692-707)、`fenToBoard` (709-741)、`validateChessBoard` (646-690)、`ChessBoard.initChessBoard` (166-202)、`ChessBoard.fenCode` (270-300)。

- [x] Step 1: 写失败测试：开局 FEN 往返、翻转 FEN 归一化、`is_reverse`、非法 FEN → `None`、`validate_board`（缺将/多兵）。
- [x] Step 2: `cargo test -p xq-core` 确认编译失败。
- [x] Step 3: 实现 board 模块。
- [x] Step 4: `cargo test -p xq-core` 全绿。

### Task 2: moves 模块 — can_go 全棋子走法

**Files:**
- Create: `crates/xq-core/src/moves.rs`
- Modify: `crates/xq-core/src/lib.rs`

**Interfaces (Produces):**
- `pub fn can_go(grid: &Grid, from: Point, to: Point) -> bool`（对应 `canGo(board, x1, y1, x2, y2)`，x=行、y=列的 Java 参数在本函数内已换算为 Point）

**Java 参考：** `XiangqiUtils.canGo` (65-196)。

- [x] Step 1: 每种棋子写正反例测试（车/马腿/象眼与过河/士/将宫/炮架/兵过河）。
- [x] Step 2: 确认失败。
- [x] Step 3: 实现 `can_go`。
- [x] Step 4: 测试全绿。

### Task 3: moves 模块 — is_jiang / is_sha

**Files:**
- Modify: `crates/xq-core/src/moves.rs`

**Interfaces (Produces):**
- `pub fn is_jiang(grid: &Grid, is_red: bool) -> bool`
- `pub fn is_sha(grid: &Grid, is_red: bool) -> bool`

**Java 参考：** `XiangqiUtils.isJiang` (198-344)、`isSha` (346-357)、`jieJiang` (358-641)。逐分支照搬（含将帅照面、邻格兵、马腿/象眼、炮架、士象九宫约束）。

- [x] Step 1: 测试：开局双方均不将军；将帅照面局面双方被将军；车/炮/马/兵将军局面；双车错杀 `is_sha(black)=true`。
- [x] Step 2: 确认失败。
- [x] Step 3: 实现 `is_jiang` + `jie_jiang` + `is_sha`。
- [x] Step 4: 测试全绿。

### Task 4: moves 模块 — 局面演化与着法工具

**Files:**
- Modify: `crates/xq-core/src/moves.rs`

**Interfaces (Produces):**
- `pub struct MoveOutcome { pub captured: char, pub check: bool, pub mate: bool }`
- `pub enum MoveError { Illegal, SelfCheck }`（serde，供 M1b IPC 用）
- `pub fn apply_move(grid: &mut Grid, step: Step) -> Option<MoveOutcome>`（送将回退，对应 `ChessBoard.move` 374-411 的纯逻辑部分）
- `pub fn try_move(grid: &Grid, from: Point, to: Point) -> Result<(Grid, MoveOutcome), MoveError>`（先 `can_go`，返回新棋盘）
- `pub fn tactic_list(grid: &Grid, red_go: bool) -> Vec<Step>`（对应 `getTacticList` 413-429，保留遍历顺序）
- `pub fn step_for_engine(step: Step) -> String`
- `pub fn step_for_board(mv: &str) -> Option<Step>`

- [x] Step 1: 测试：挡住将帅照面的车横移被拒（SelfCheck）；正常着法返回 check/mate/captured；`tactic_list` 开局包含 `b2b6`、`h2e2` 且不含过河象着法；着法串往返。
- [x] Step 2: 确认失败。
- [x] Step 3: 实现。
- [x] Step 4: 测试全绿。

### Task 5: notation 模块 — 中文记谱

**Files:**
- Create: `crates/xq-core/src/notation.rs`
- Modify: `crates/xq-core/src/lib.rs`

**Interfaces (Produces):**
- `pub fn translate(grid: &Grid, mv: &str, has_go: bool) -> String`
- `pub fn translate_pv(grid: &Grid, moves: &[String]) -> String`（对应 `ChessBoard.translate(List)` 512-527：逐个翻译后原始落子）

**Java 参考：** `XiangqiUtils.translate` (855-896)、`getPos` (898-904)、`getSameFilePrefix` (906-977)、`map` (38-62)。注意：红方用中文数字，黑方用全角数字 `０-９`；重复车/炮/马用前/后，多兵用前/中/后或序数。

- [x] Step 1: 测试：`h2e2`→炮二平五、`b0c2`→马八进七、`a3a4`→兵九进一、黑方 `a9a8`→车９进１、三兵同线序数、双车同线前/后。
- [x] Step 2: 确认失败。
- [x] Step 3: 实现。
- [x] Step 4: 测试全绿。

### Task 6: Java 差分 fixtures 生成器

**Files:**
- Create: `tools/fixture-gen/FixtureGen.java`
- Create: `tools/fixture-gen/generate.sh`
- Create: `crates/xq-core/tests/fixtures/java-core.json`（由脚本生成后保留）

**做法：** 普通 `main`，只调用 `XiangqiUtils` 并在本地复刻 `stepForEngine`/`fenCode`/原始落子（刻意不触碰 `ChessBoard`——其静态块会构造 `SoundPlayer`/`AudioClip`，需要 JavaFX toolkit）。局面列表含：开局、翻转开局、将帅照面、车将军、炮将军、马将军、兵将军、双车绝杀、双车同线、四兵同线、中局（原始落子 8 步导出 FEN）。每个局面输出 `rows/valid/reversed/jiangRed/jiangBlack/shaRed/shaBlack/tacticsRed/tacticsBlack`（tactics 排序后输出）。记谱用例：开局 8 步、双炮、双车同线、三兵进、三兵横移、四兵进、过河黑卒。

**运行命令（Git Bash，仓库根目录）：**
```bash
bash tools/fixture-gen/generate.sh
```
（脚本内部设置 `JAVA_HOME=/c/Users/zuorn/.jdks/ms-21.0.10` 并调用 `mvn`/`javac`/`java`，可用 `JAVA21_HOME` 覆盖。）

- [x] Step 1: 写 `FixtureGen.java` 与 `generate.sh`。
- [x] Step 2: 运行脚本，确认 JSON 生成且 `positions`、`translations` 数量符合预期。

### Task 7: Rust 差分对拍测试

**Files:**
- Create: `crates/xq-core/tests/java_fixtures.rs`

**Interfaces (Consumes):** `INIT_FEN`、`fen_to_board`、`board_to_fen`、`is_reverse`、`validate_board`、`tactic_list`、`is_jiang`、`is_sha`、`translate`、`step_for_engine`、`step_for_board`。

- [x] Step 1: 写测试：对每个 position 校验 rows/FEN 往返/标志位/双方 tactics（排序后比较）；对每个 translation 依次 `translate` 并原始落子，比较中文序列与 finalFen。
- [x] Step 2: 运行；任何不一致都修 Rust 实现（以 Java 为准），直到全绿。
- [x] Step 3: 运行 `cargo test -p xq-core` 与 `cargo check --workspace` 确认整体无回归。

## 验收

- `cargo test -p xq-core` 全部通过（含差分对拍）。
- fixtures ≥ 11 个局面、≥ 6 组记谱。
- 未触碰 `src/main/java` 既有文件与 `pom.xml`。
