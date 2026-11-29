# M4b2a 补充：棋谱两列着法表 实现计划

> **执行记录：** 2026-11-29 完成；`cargo test --workspace` 94 项（93 通过 + 1 忽略），`npm run build` 绿，`npm run tauri dev` 启动无运行时错误。

**目标：** 棋谱面板改为 Java 版样式的两列着法表：顶部「开始」，每回合一行为「行号 | 红方 | 黑方」，当前步高亮；回放与当前对局统一展示。

**范围：** 仅显示层改造与对局记谱数据源；不含备注编辑、分支树（仍属 M4b2b）。

**依赖：** M4b2a 的 `build_linear`；M4b1 的回放跳转。

## 全局约束

- `src/main/java` 与 `pom.xml` 只读；记谱规则只存在于 `xq-core`（复用 `build_linear` 的中文着法，不新增规则逻辑）。
- 回放浏览期间不刷新对局记谱（此时 `history` 是棋谱文件的）。
- 不执行 git commit / push。

---

## Task 1：后端对局记谱命令

**Files:**
- Modify: `src-tauri/src/manual.rs`、`src-tauri/src/lib.rs`

- [x] `manual_annotate(fen, moves) -> Vec<String>`：空历史直接返回；否则 `build_linear` 后沿主链收集 `cn`（`child.cn` 由 `translate` 按走子前局面生成）。
- [x] 3 项单元测试：开局两步中文记谱、黑先 FEN 与空历史、非法着法拒绝。

## Task 2：前端记谱数据源

**Files:**
- Modify: `web/src/services/manual.ts`、`web/src/stores/game.ts`、`web/src/stores/manual.ts`

- [x] `manualIpc.annotate`。
- [x] `game.historyVersion`：`load`、`play`、`loadReplay`、`restoreSession` 变更历史时自增（历史被整体替换且长度相同时仍能触发）。
- [x] `manual.record` + `refreshRecord()`：带请求序号防乱序；`replayMode` 期间跳过；失败时清空列表。
- [x] 面板监听 `historyVersion`：清「已保存」提示并刷新记谱（`immediate` 首次挂载也执行）。

## Task 3：两列着法表 UI

**Files:**
- Modify: `web/src/components/ManualPanel.vue`

- [x] 统一网格：`26px | 1fr | 1fr`，行号右对齐；顶部「开始」行（两侧装饰线；回放可点击回开局，`cursor=-1` 高亮）。
- [x] 红方着法红色加粗，黑方常规色；当前步（回放=游标、对局=最后一步）强调色描边；奇数步缺黑方时占位留空。
- [x] 回放着法可点击跳转并保留首/上/下/末与步数计数；备注显示在着法下方小字；自动滚动当前步。
- [x] 当前对局保留「X 步 / 未保存 / 保存 / 另存为」行，列表只读、限高 168px 滚动；打开/关闭棋谱流程不变。

## 验证

- [x] `cargo test --workspace`：94 项（93 通过 + 1 忽略），全绿（`tchess` 22 项含 9 项 manual）。
- [x] `npm run build`（vue-tsc + vite）通过。
- [x] `npm run tauri dev` 启动窗口无运行时错误；退出后无残留进程（tchess/1420 均已清理）。
- [ ] 人工核对：真实窗口对弈时棋谱逐回合显示红黑着法，打开 PGN 回放高亮/点击跳转、备注与省略截断（待项目所有者）。
