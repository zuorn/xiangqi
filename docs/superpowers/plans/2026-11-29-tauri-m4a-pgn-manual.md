# M4a 棋谱内核与 PGN 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 在 `xq-core`/`xq-formats` 落地与 Java 版逐字段一致的棋谱树模型与 PGN 读写（中文/ICCS、编码探测、中文记谱反解），并用 Java 差分 fixtures 锁定行为；本轮不含 UI。

**Architecture:** 中文记谱反解属于规则/记谱语义，放进 `xq-core::notation`；棋谱模型、PGN 解析/序列化、编码探测放进 `xq-formats` 新模块 `manual`。Fixture 生成器扩展 `tools/fixture-gen`，用真实 Java 类产出期望值，Rust 侧对拍。

**Tech Stack:** Rust 2021、`encoding_rs`（GBK 解码）、serde_json（fixtures）；Java 侧复用 `PgnChessManualImpl`、`XiangqiUtils.translateCnMove`。

**Spec:** `docs/superpowers/specs/2026-11-29-tauri-migration-design.md`（M4 行）；Java 权威实现：`src/main/java/com/sojourners/chess/manual/PgnChessManualImpl.java`、`manual/ChessManualService.java`、`model/ManualRecord.java`、`util/XiangqiUtils.java:743-853`。

## Global Constraints

- `src/main/java` 与 `pom.xml` 冻结，只读；新增生成器放 `tools/`。
- Java 行为是验收基准；差分不过时改 Rust，绝不改 fixtures 或“修正” Java 怪癖。
- 规则/记谱只存在于 `xq-core`；`xq-formats` 只做格式与模型。
- 不执行 git commit / push；AI 记录只写 docs/plan 与 TODO.md。
- Windows 优先：PGN 写出统一 `\r\n`（Java Windows 的 `System.lineSeparator()` 行为）。

## 行为对齐要点（Java 权威）

1. **模型**：`ManualRecord{id, score, move, cnMove, remark, next, list}`，`ChessManual{name,date,city,black,red,fenCode,head}`；head 为 `id=0, cnMove="开始局面", score=0`。
2. **PGN 读**：编码探测顺序 UTF-8 → GBK → ISO-8859-1，BOM 优先（UTF-8/UTF-16BE/LE，BOM 保留在文本里，与 `new String(bytes, cs)` 一致）；`valid` = 前 1000 字符 CJK 占比 > 5%，或前 500 字符中 `?`/`` 不超过 10 个。
3. **标签**：仅解析行首 `[Tag "value"]`，`sp>1 && q1>sp && q2>q1`；Event/Site/Date/Red/Black/FEN/Format（默认 Chinese）。
4. **着法扫描**：`{...}` 备注挂到上一步（无上一步则 head，覆盖式）；数字后跳到下一个 `.`；`1-0/0-1/1/2-1/2/*` 结束；ICCS 形如 `a0-a1`/`a0a1`，或 Format=ICCS 时一切 token 视为 ICCS；Chinese 模式下非 ICCS token 记为 cnMove 并线性接链（`next=0`）。解析后 FEN 为空补初始 FEN，含 `" r "` 替换为 `" w "`。
5. **翻译**：Chinese 模式沿主链逐条 `translateCnMove`（只走 main line）；ICCS 模式 DFS 全树 `translate`（进入前落子、返回后撤销）。
6. **写**：固定标签顺序 Game/Event/Site/Date/Red/Black/Result/FEN/Format；head 备注 + 空行 + 每步 `n. `/四空格 + cnMove + 空格 + `{remark}`，末尾 `*`；`null` 元数据按 Java 字符串拼接输出 `null`；UTF-8。
7. **中文反解 `translateCnMove`**：`cnMap` 车→r 马→n 相→B 象→b 士→a 仕→A 将→k 帅→K 炮→C 卒→p 兵→P，一..九→全角１..９；ASCII 1-9 先转全角；`isRed = 目的地是中文数字`；前/中/后、一二三四五同线消歧、按列定位三种前缀；按兵种计算目标格；长度 <4 返回空。Java 对非法输入会 NPE/越界，Rust 返回 `None` 并跳过翻译（安全化偏差，fixtures 不含非法样本）。

---

### Task 1: xq-core 中文记谱反解

**Files:**
- Modify: `crates/xq-core/src/notation.rs`
- Modify: `crates/xq-core/src/lib.rs`（导出 `cn_to_step`）
- Test: 同文件 `#[cfg(test)]`

**Interfaces:**
- Produces: `pub fn cn_to_step(grid: &Grid, text: &str) -> Option<Step>`；复用 `xq_core::step_for_engine(step)` 得到引擎着法。

- [x] 写失败测试：初始局面 `炮二平五`→`h2e2`、`马８进７`→`h9g7`（黑全角）、`炮2平5`→`h2e2`（ASCII 数字）、`车二进六`、`兵七进一`；构造双车同线 FEN 验证 `前车进一`/`后车进一`；三兵同线验证 `中兵平…`。
- [x] `cargo test -p xq-core cn_to_step` 失败确认。
- [x] 按 Java 743-853 逐行移植（含默认 from=0 的未命中行为；越界返回 None 防 panic）。
- [x] 测试通过。

### Task 2: xq-formats 棋谱模型与 PGN

**Files:**
- Create: `crates/xq-formats/src/manual/mod.rs`
- Create: `crates/xq-formats/src/manual/pgn.rs`
- Modify: `crates/xq-formats/src/lib.rs`（`pub mod manual;`）
- Modify: `crates/xq-formats/Cargo.toml`（`encoding_rs = "0.8"`）
- Test: 两文件内 `#[cfg(test)]`

**Interfaces:**
- `pub struct ManualRecord { pub id: i32, pub score: Option<i32>, pub mv: Option<String>, pub cn: Option<String>, pub remark: Option<String>, pub next: usize, pub children: Vec<ManualRecord> }`
- `pub struct ChessManual { pub name/date/city/red/black: Option<String>, pub fen: String, pub head: ManualRecord }`
- `pub fn parse_pgn_text(text: &str) -> ChessManual`
- `pub fn read_pgn(path: &Path) -> Result<ChessManual, String>`
- `pub fn pgn_text(cm: &ChessManual) -> String`
- `pub fn save_pgn(cm: &ChessManual, path: &Path) -> Result<(), String>`
- 编码：`decode_pgn(bytes) -> String`（pub(crate) 供测试）。

- [x] 失败测试：最小中文 PGN 文本解析（标签/备注/步数）；`pgn_text` 往返；GBK/BOM 解码单测。
- [x] 实现模型 + 解析 + 翻译 + 写出（`\r\n`），跑绿。
- [x] `cargo test -p xq-core -p xq-formats` 绿。

### Task 3: Java fixtures

**Files:**
- Create: `tools/fixture-gen/PgnFixtureGen.java`
- Modify: `tools/fixture-gen/generate.sh`
- Output: `crates/xq-formats/tests/fixtures/manual/*.pgn`、`crates/xq-formats/tests/fixtures/manual.json`

样本文件：`cn-utf8.pgn`（起始局面、备注、结果）、`cn-gbk.pgn`（GBK 元数据/着法）、`iccs.pgn`、`digits.pgn`（ASCII 数字中文记谱）、`cn-black.pgn`（FEN 黑先）、`mirror-fen.pgn`（` r ` 侧）、`utf8-bom.pgn`。
JSON：
- `files[]`：文件名、元数据、head 备注、线性记录（id/mv/cn/remark/score）、`savedText`（Java 重新保存后的 UTF-8 文本）。
- `cnMoves[]`：`{fen, text, move}`，由 `XiangqiUtils.translateCnMove` 产出。
- `treeWrite`：Java 构造含分支的棋谱保存文本（验证只写主链）。

- [x] 写生成器（反射/直接调用均可，JavaFX 类不可初始化 → 只用 `XiangqiUtils` 静态方法与 `PgnChessManualImpl`）。
- [x] `bash tools/fixture-gen/generate.sh` 生成并存盘核对。

### Task 4: Rust 差分测试

**Files:**
- Create: `crates/xq-formats/tests/manual_diff.rs`

- [x] `cnMoves` 对拍：`fen_to_board` + `cn_to_step` + `step_for_engine`。
- [x] 每个 PGN 文件：`read_pgn` 后逐字段比对元数据/head/线性记录；`pgn_text` 与 `savedText` 逐字节一致。
- [x] `treeWrite`：Rust 构造相同主链+分支，`pgn_text` 与 Java 一致（分支不写出）。
- [x] `cargo test -p xq-formats` 全绿。

### Task 5: 收尾

- [x] `cargo test --workspace`、`npm run build` 绿。
- [x] TODO.md M4 勾选 M4a（注明不含 UI）、memory 更新。
- [x] 不提交 git；报告中文。
