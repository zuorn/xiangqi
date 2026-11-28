# M3a 本地开局库（XQB/OBK/PF）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 本地开局库（XQB、冰河 OBK、PF）读取与选招策略与 Java 版逐位一致，书面板可用，自动对弈命中库招时按 Java 语义直接走子。

**Architecture:** 新增 `crates/xq-formats`（rusqlite bundled + 自研只读 OBK 读取器）：Zobrist/c90-san90 原样移植、XQB 键编码与镜像、PF 直查、四种选招策略。`src-tauri` 新增 `BookManager`（books.json 持久化、读者复用、查询命令），`engine_analyze` 在自动走子路径（model 为 time/depth/nodes）先查库，命中则按库延迟随机等待后直接发 `bestmove`，不启动引擎搜索（无限思考不查库，同 Java）。前端新增书库服务/Store 与侧栏「开局库」卡片，双击走子。

**Tech Stack:** Rust（xq-core/xq-formats/rqsqlite bundled/Tauri 2）+ Vue 3 + Pinia。

**Spec:** `docs/superpowers/specs/2026-11-29-tauri-migration-design.md`；Java 参照 `openbook/*`、`util/ZobristUtils.java`、`openbook/reader/ObkReader.java`、`enginee/Engine.analysis`、`controller/Controller.doOpenBook/showBookResults/bookTableClick`。

## Global Constraints

- 不修改 `src/main/java`、`pom.xml`；Java 行为是验收基准。
- Zobrist 表、c90/san90、XQB 键编码、vmove 解码、胜率公式、排序规则与 Java 逐位一致；随机策略（FULL_RANDOM/POSITIVE_RANDOM）不做确定性对拍。
- 库延迟语义：命中库招且 `delayEnd > 0 && delayEnd >= delayStart` 时随机等待 `[start, end)` 毫秒；无限思考模式不查库（Java `Engine.analysis`）。
- 脱谱步数：`ply/2 >= offManualSteps` 后不查本地库。
- 默认值同 Java：`enabled=true`、`moveRule=BEST_SCORE`、`offManualSteps=9999`、延迟 0/0。
- 本轮不含云库与 PGN 库。
- 里程碑收尾复核：`cargo test --workspace`、`npm run build`、真机验证、退出无残留进程。
- AI 不执行 git commit / push。

---

### Task 1: `crates/xq-formats` 骨架 + Zobrist/vmove

**Files:**
- Create: `crates/xq-formats/Cargo.toml`、`crates/xq-formats/src/lib.rs`、`zobrist.rs`、`zobrist_table.rs`
- Modify: `Cargo.toml`（workspace members）

- 用脚本从 `ZobristUtils.java` 提取 3584 个 u64 常量生成 `zobrist_table.rs`（文件头注明来源）。
- `zobrist_key(grid, red_go, left_right_swap) -> u64`：`pieces` 映射 K=0..P=6、k=7..p=13；`c90[y*9+x]`；红方走棋异或 `0xA0CE2AF90C452F58`。
- `move_from_vmove(vmove: i32, swapped: bool) -> Option<String>`：`first=vmove>>8`、`second=vmove&255`；swap 时 `col = 14 - col%16`；c90→san90 得 `a9i9` 风格引擎串。
- 单测：与 Task 4 fixtures 的 zobrist/vmove 向量对拍（先允许 skip，fixtures 生成后启用）。

### Task 2: XQB 读取

**Files:**
- Create: `crates/xq-formats/src/xqb.rs`

- 移植 `FenToKey`（含 black-to-move 的颜色翻转、UD 镜像、LR 镜像与位打包）；返回 `(key bytes, rows, cols, mirror_ud, mirror_lr)`。
- 查询 `select Move,Score,Win,Draw,Lost,Valid,Memo from book where key=?`（BLOB 绑定，等价 Java `x'..'`）。
- `MirrorMove` 解码 → `stepForEngine(fromX,fromY,toX,toY)`；胜率 `trunc(10000*(win+draw/2.0)/total)/100`。
- 单测：XQB 键向量（fixtures）、镜像着法解码。

### Task 3: PF 与 OBK 读取

**Files:**
- Create: `crates/xq-formats/src/pf.rs`、`obk.rs`、`vmove.rs`（如需拆分）

- PF：`SELECT vscore,vwin,vdraw,vlost,vmemo,vmove FROM pfBook WHERE vkey=? AND vvalid=1`（i64 绑定）。
- OBK：逐行移植 `ObkReader`（只读、页缓存、varint、record/overflow、schema/列解析、vkey 索引二分、unsigned u64 比较、sidecar/变更检查），`find(key) -> Vec<ObkEntry>`；filter `valid==1`；memo TEXT 用库编码、BLOB 用 UTF-8。
- 单测：小样本库（fixtures）查询对拍；unsigned 比较辅助函数边界测试。

### Task 4: 策略/管理器 + Java 差分 fixtures

**Files:**
- Create: `crates/xq-formats/src/policy.rs`、`manager.rs`
- Modify: `tools/fixture-gen/FixtureGen.java`（或新增 BookFixtureGen.java + generate.sh 追加）、`tools/fixture-gen/generate.sh`
- Create: `crates/xq-formats/tests/fixtures/*`、`crates/xq-formats/tests/java_diff.rs`

- `MoveRule`：BEST_SCORE/BEST_WINRATE 稳定降序；POSITIVE_RANDOM=正分区间内洗牌、其余按分降序；FULL_RANDOM=整体洗牌（记录与 Java 随机比较器的偏差）。
- `Manager`：按配置顺序拼接各库结果（每库先排序）。
- fixture-gen：用 JDBC 生成 `sample.xqb`/`sample.obk`/`sample.pfBook`（正数键、多着法、含镜像条目）与 `java-books.json`：Zobrist（常态/左右镜像）、vmove 解码、XQB 键 hex、每库 BEST_SCORE/BEST_WINRATE 查询结果、多库合并顺序。XQB 键因 `ChessBoard` 静态初始化不可加载，采用**逐行复制的 FenToKey/BookQuery** 生成期望值，文件头注明。
- Rust 差分测试读取 JSON 与样本库逐字段比对。

### Task 5: Tauri BookManager 与命令

**Files:**
- Create: `src-tauri/src/books.rs`
- Modify: `src-tauri/src/lib.rs`、`src-tauri/Cargo.toml`（xq-formats、rusqlite 位于 crate 内）

- `BookSettings { books: Vec<String>, enabled, move_rule, off_manual_steps, delay_start, delay_end }`，默认同 Java，持久化 `books.json`（app_config_dir）。
- 命令：`book_settings`、`book_add(path)`（打开成功才加入）、`book_remove(path)`、`book_set_enabled`、`book_set_move_rule`、`book_set_off_manual`、`book_set_delay`、`book_query(fen, off_manual)`（返回 mv/cn/score/winRate/win/draw/lost/note/source，cn 用 `xq_core::translate`）。
- 打开失败逐库跳过（同 Java 捕获异常），新增失败返回错误串。

### Task 6: 自动对弈查库

**Files:**
- Modify: `src-tauri/src/engine.rs`

- `EngineManager` 增加 `search_gen: Arc<AtomicU64>`；每次 `engine_analyze`/`engine_stop`/`shutdown` 递增。
- `engine_analyze`：先递增 gen、抢占旧搜索；若 `model` 为 time/depth/nodes 且书库启用，查询本地库（`moves.len()/2 >= off_manual_steps`）；命中则按延迟 spawn 线程，到时 gen 未变则 emit `engine://bestmove`（mv=库招），不启动搜索；否则照旧。
- 单测：延迟取值边界、gen 失效时不发 bestmove（可提取纯函数测试）。

### Task 7: 前端服务/Store/面板

**Files:**
- Create: `web/src/services/book.ts`、`web/src/stores/book.ts`、`web/src/components/BookPanel.vue`
- Modify: `web/src/App.vue`、`web/src/styles/base.css`、`web/src/stores/game.ts`（新增 `playEngineMove`）

- 服务封装 `book_*` 命令；Store 管 settings/hits/loading 与操作。
- 面板：引擎面板与局势图之间；顶部开关；列表（着法/分数/胜率/来源，双击走子，引擎方行棋时禁用）；「设置」折叠区（库列表增删、策略、脱谱步数、延迟）。
- 面板 watch `game.fen/history.length/settings` 查询；脱谱后显示提示；开关关闭清空。
- `game.playEngineMove(mv)`：校验轮次/未终局，解析引擎着法并 `play`。

### Task 8: 验证

- [ ] `cargo test --workspace`、`npm run build`。
- [ ] 真机：添加样本库→开关启用→初始局面显示库招；双击走子；引擎执红自动走库招（无引擎搜索、延迟生效）；脱谱步数调小后库招消失；删除库后列表空；退出无残留进程。
- [ ] 勾选 `TODO.md` M3 本地库项并记录验证。

## 验收

相同局面下本地库查询结果（着法/分数/胜率/备注/顺序）与 Java 一致；自动对弈库招与延迟/脱谱语义与 Java 一致；面板可管理并走子。
