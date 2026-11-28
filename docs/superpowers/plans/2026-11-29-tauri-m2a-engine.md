# M2a 引擎管理与实时分析实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 添加/管理外部 UCI/UCCI 引擎，对当前局面实时分析：右侧面板显示深度/分数/NPS/时间/MultiPV/PV（中文着法），棋盘显示最佳着法箭头；停止/退出不留残留进程。

**Architecture:** 新建 `crates/xq-engine`（协议解析 + 进程会话 + 探测，零第三方依赖）；`src-tauri` 引擎管理状态机（配置 JSON 持久化、命令、事件转发、PV 用 xq-core 翻译）；前端 `stores/engine.ts` + `EnginePanel.vue`，棋盘组件新增箭头渲染。规则/记谱全部复用已对拍的 `xq-core`。

**Tech Stack:** Rust 2021 标准库（进程/线程/mpsc）+ serde/serde_json；Tauri 2 + plugin-dialog；Vue 3 + Pinia。

**Spec:** `docs/superpowers/specs/2026-11-29-tauri-migration-design.md`

## Global Constraints

- 引擎为外部进程（与原版一致），仓库不带引擎二进制；本机验证用 `C:\Users\zuorn\Downloads\pikafish\pikafish-avx2.exe`。
- 协议兼容 UCI 与 UCCI（option 语法、`setoption` 差异照 Java `Engine.java`）。
- 不修改 `src/main/java` 与 `pom.xml`；AI 不执行 git commit / push。
- 优先复用 Java 语义：`info` 行宽松解析（score 可带 cp 或纯数字）、`bestmove` 校验 4 字符、探测时排除 Threads/Hash 选项、工作目录取引擎 exe 所在目录。
- 分析事件：`engine://info`（含中文 PV）、`engine://bestmove`。
- M2a 不做：引擎自动走子、时间模式设置、比分图、开局库。

---

### Task 1: xq-engine 协议解析

**Files:**
- Create: `crates/xq-engine/Cargo.toml`
- Create: `crates/xq-engine/src/lib.rs`
- Create: `crates/xq-engine/src/protocol.rs`
- Modify: `Cargo.toml`（workspace members 增加）

**Interfaces (Produces):**
- `pub struct Info { depth, seldepth, multipv, score_cp: Option<i32>, score_mate: Option<i32>, nodes, nps, hashfull, time_ms, pv: Vec<String> }`
- `pub struct BestMove { mv: Option<String>, ponder: Option<String> }`
- `pub struct EngineOption { name: String, value: String }`
- `pub enum Protocol { Uci, Ucci }`（`as_str`）
- `pub fn parse_info(&str) -> Option<Info>`：UCI `score cp X` / `score mate X` / UCCI `score X` 均支持；至少解析出字段或 pv 才返回。
- `pub fn parse_bestmove(&str) -> Option<BestMove>`：`(none)`/`none` → mv None；否则校验 `[a-i][0-9][a-i][0-9]`。
- `pub fn parse_option(&str) -> Option<EngineOption>`：`option name ... type ... default ...`，截断 ` min `/` max `。
- 单测：Pikafish 风格 info、UCCI 纯数字 score、multipv、bestmove ponder/无、option 各类。

- [x] Step 1: 写解析器与单测。
- [x] Step 2: `cargo test -p xq-engine` 全绿。

### Task 2: xq-engine 进程会话与探测

**Files:**
- Create: `crates/xq-engine/src/session.rs`
- Create: `tools/fake-engine/mock-uci.mjs`
- Create: `crates/xq-engine/tests/session.rs`

**Interfaces (Produces):**
- `EngineSession::start(program: &OsStr, args: &[&OsStr]) -> io::Result<(EngineSession, Receiver<String>)>`：stdout 行流经 channel；工作目录=程序所在目录；stderr 丢弃；Windows 隐藏控制台窗口。
- `send(&mut self, cmd: &str)`；`Drop`：发送 `quit` → 等待 300ms → `kill`。
- `probe(program, args) -> io::Result<Option<Probe>>`，`Probe { protocol, options }`：先 `uci` 等 1.5s 的 `uciok`，失败再 `ucci` 等 1.5s；收集 option 并排除 Threads/Hash。

**假引擎 `mock-uci.mjs`：** 支持 uci/ucci 双模式（`node mock-uci.mjs ucci`），响应 `uci/ucci/isready/position/go/stop/quit`；`go` 后每 30ms 递增深度输出 info 行（含 multipv 1/2），`stop` 后输出 `bestmove h2e2 ponder h9g7`。

- [x] Step 1: 实现会话与脚本。
- [x] Step 2: 集成测试：uci 探测（选项含 MultiPV、不含 Hash）、ucci 探测、分析行流、stop→bestmove、quit 后收尾。
- [x] Step 3: `cargo test -p xq-engine` 全绿。

### Task 3: Tauri 引擎命令层

**Files:**
- Create: `src-tauri/src/engine.rs`
- Modify: `src-tauri/src/lib.rs`（manage 状态、注册命令、dialog 插件、`RunEvent::Exit` 关闭引擎）
- Modify: `src-tauri/Cargo.toml`（xq-engine、tauri-plugin-dialog）
- Modify: `src-tauri/capabilities/default.json`（`dialog:default`）
- Modify: `package.json`（`@tauri-apps/plugin-dialog`）

**Interfaces (Produces)：**
- 配置持久化 `engines.json`（app config dir）：`{ engines: [{name,path,protocol,options}], selected }`。
- 命令：
  - `engine_settings() -> { engines, selected }`
  - `engine_add(path) -> EngineConfig`（探测成功才入库；name=文件名去后缀，重名追加序号；同路径复用）
  - `engine_remove(name)` / `engine_select(name)`
  - `engine_set_multipv(n)`（写回选中引擎 options.MultiPV 并持久化；运行中的进程直接重启，因为引擎不保证搜索中接受 setoption）
  - `engine_analyze(fen, moves)`：按需启动/切换引擎，发送 `position fen ... moves ...` + `go infinite`
  - `engine_stop()` / `engine_shutdown()`
- 事件转发线程：`parse_info` → 用当前局面 `translate_pv` 生成 `cn` → `engine://info`；`parse_bestmove` → `engine://bestmove`。
- 命令错误码：`no_engine` / `probe_failed` / `bad_fen` / `spawn_failed`。
- `RunEvent::Exit` 释放引擎，避免残留进程。

- [x] Step 1: 实现设置读写与命令。
- [x] Step 2: `cargo test --workspace`、`cargo check` 通过。

### Task 4: 前端引擎面板与箭头

**Files:**
- Create: `web/src/services/engine.ts`
- Create: `web/src/stores/engine.ts`
- Create: `web/src/components/EnginePanel.vue`
- Modify: `web/src/stores/game.ts`（走子历史 `history`，走子后通知引擎重分析）
- Modify: `web/src/components/ChessBoardCanvas.vue`（`tips` 箭头渲染，样式照 `BaseBoardRender.drawStepTips`：紫 `#800080` 第一路、绿 `#008000` 其余、白字、alpha 0.6）
- Modify: `web/src/App.vue`、`web/src/styles/base.css`（右侧面板布局；`tauri.conf.json` minWidth 调至 1080）

**行为：** 面板含引擎下拉、添加（文件选择）/删除、开始/停止分析、分析路数 1–5；分析中每次走子/重新开始后自动重分析；绝杀后停止；行列表显示序数、分数（cp 两位小数/杀 N）、深度、NPS、时间、中文 PV；棋盘按路数画箭头（1 路紫、其余绿）。

- [x] Step 1: 实现服务/store/面板/箭头。
- [x] Step 2: `npm run build` 通过。

### Task 5: 真机验证

- [x] Step 1: `tauri dev` + CDP：添加 Pikafish → 分析开局 → 收到 info 事件、面板刷新、箭头出现；停止后事件停止；切换局面自动重分析。
- [x] Step 2: 关闭应用后确认无 `pikafish` 残留进程；截图留档。

## 验收

- 添加 Pikafish 后点击分析，面板实时显示深度/分数/NPS/时间/MultiPV 中文 PV，棋盘出现最佳着法箭头。
- 停止分析、切换引擎、删除引擎、退出应用均无残留进程。
- `cargo test --workspace`、`npm run build` 全绿。
