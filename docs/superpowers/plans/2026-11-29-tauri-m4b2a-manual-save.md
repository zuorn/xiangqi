# M4b2a 记谱与保存 PGN 实现计划

> **执行记录：** 2026-11-29 完成；`cargo test --workspace` 91 项（90 通过 + 1 忽略），`npm run build` 绿，`npm run tauri dev` 启动无运行时错误。

**目标：** 对局走子自动进入当前棋谱主链，可保存/另存为 PGN，并显示未保存标记。

**范围：** 记谱、保存/另存为、脏标记；不含备注编辑、分支树、自动保存。

**依赖：** M4a 的 PGN 写出与 `translate`；M4b1 的棋谱面板与回放。

## 全局约束

- `src/main/java` 与 `pom.xml` 只读；规则/记谱仅存在于 `xq-core`。
- 保存只写主链，版式与 Java `saveChessManual` 对齐（固定标签序、`\r\n`、UTF-8）。
- 浏览棋谱不得污染当前对局；不执行 git commit / push。

---

## Task 1：后端构建与保存

**Files:**
- Modify: `crates/xq-formats/src/manual/mod.rs`
- Modify: `src-tauri/src/manual.rs`、`src-tauri/src/lib.rs`

- [x] `build_linear(fen, moves)`：逐步 `translate` 生成中文记谱、`try_move` 校验并推进局面，按解析器同款反向嵌套构建主链。
- [x] 4 项单元测试：主链嵌套与 cn、黑先 FEN、非法着法拒绝、经 PGN 文本往返。
- [x] `manual_save(fen, moves, path)`：`build_linear` + `save_pgn`，返回步数；临时文件写入后 `manual_open` 回读断言。

## Task 2：前端记谱状态与快照

**Files:**
- Modify: `web/src/stores/game.ts`、`web/src/stores/manual.ts`、`web/src/services/manual.ts`

- [x] `game`：`startFen`、`savedPath`、`savedMoves`、`dirty` getter；`markSaved`；新开局重置。
- [x] `snapshotSession` / `restoreSession`：打开棋谱前保存当前对局（局面、历史、比分、引擎执子、保存状态），关闭后恢复并续接分析/自动对弈。
- [x] `manual.saveTo(path)`：调用 `manual_save`、更新保存状态、提示或错误；回放/浏览中禁止保存。

## Task 3：面板保存 UI

**Files:**
- Modify: `web/src/components/ManualPanel.vue`

- [x] 未浏览时显示「当前对局」行：步数、未保存/已保存、保存/另存为；无着法禁用；自动补 `.pgn`。
- [x] 有新的走子后清除“已保存”提示；错误与提示就地显示。
- [x] 浏览棋谱时隐藏当前对局行；关闭恢复原对局。

## 验证

- [x] `cargo test --workspace`：91 项（90 通过 + 1 忽略），全绿。
- [x] `npm run build`（vue-tsc + vite）通过。
- [x] `npm run tauri dev` 启动窗口无运行时错误；退出后无残留进程。
- [ ] 人工核对：真实窗口走子后保存/另存 PGN，再打开回放并核对中文记谱与未保存标记（待项目所有者）。
