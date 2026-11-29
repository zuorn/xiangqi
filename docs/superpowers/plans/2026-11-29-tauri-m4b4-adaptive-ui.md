# M4b4 自适应界面 / 设置弹窗 / 更名 RCHESS 实现记录

> **执行记录：** 2026-11-29 完成；`cargo test --workspace` 94 项（93 通过 + 1 忽略），`npm run build` 绿，`npm run tauri dev` 窗口标题 RCHESS；内置浏览器 + IPC 桩在 1000×790、约 797×773、742×720 三种视口下核对无面板遮挡，两个设置弹窗正常。

**目标：** 按 xiangqiai.com 的方式自适应布局（任何窗口尺寸下面板互不遮挡），设置项收进模态弹窗，棋盘下方的导航与局势图重排，软件更名 RCHESS，引擎固定时间默认 1000ms。

**范围：** 布局、导航条/局势图位置、引擎与开局库设置弹窗、名称与窗口尺寸、默认思考时间；不含新功能按钮，不含真实引擎人工对弈。

**依赖：** M4b3 工具栏 / 导航条 / 引擎双侧开关。

## 全局约束

- `src/main/java` 与 `pom.xml` 只读；工具按钮容器根元素 class 保持 `tool-buttons-container tool-buttons-container--labels`。
- 不执行 git commit / push。

---

## Task 1：自适应布局骨架

**Files:**
- Modify: `web/src/styles/base.css`、`web/src/components/ChessBoardCanvas.vue`、`web/src/App.vue`

- [x] `.game-shell` 纵向 flex 撑满视口；`.game-body` 为「棋盘列 | 侧栏」横向 flex，`justify-content: center`。
- [x] `.board-col` `flex: 1 1 auto; min-width: 0; min-height: 0`；`.board-area` 占满剩余高度并 `overflow: hidden`。
- [x] `.side-area` `flex: 0 1 320px; min-width: 264px; overflow-y: auto`，内容超高时侧栏滚动，不与其他面板重叠。
- [x] `ChessBoardCanvas` 用 `ResizeObserver` 按 `min(父宽/W, 父高/H, 1)` 等比缩放（W=672，H=744），点击坐标仍按比例换算；缩放值写入 `.board-col` 的 `--board-w`。

## Task 2：导航条与局势图重排

**Files:**
- Modify: `web/src/components/NavBar.vue`、`web/src/components/ScoreChart.vue`、`web/src/App.vue`、`web/src/components/ManualPanel.vue`

- [x] 导航条移到棋盘正下方：首/上/下/末四个按钮居中；仅回放棋谱时在左侧显示「开始 · 共 N 步」/「第 X / Y 步」，当前对局不再显示步数。
- [x] 局势图从侧栏移到导航条下方，高度 112px，宽度与棋盘对齐（`min(100%, var(--board-w, 100%))`）。
- [x] 棋谱面板移除「当前对局 N 步 / 未保存 / 尚无着法」状态行及相关样式。

## Task 3：设置弹窗与默认思考时间

**Files:**
- Modify: `web/src/components/EnginePanel.vue`、`web/src/components/BookPanel.vue`、`web/src/stores/engine.ts`

- [x] 引擎分析面板右上角齿轮按钮；「思考方式 / 数值 / 路数」移入 `modal-mask` + `modal-card` 弹窗，点遮罩或关闭按钮收起。
- [x] 开局库「设置」按钮打开同样样式的弹窗（库列表/移除/添加、选招、脱谱步数、延迟），面板不再变高展开。
- [x] 引擎固定时间默认值 5000ms → 1000ms。

## Task 4：更名 RCHESS 与窗口尺寸

**Files:**
- Modify: `web/index.html`、`web/src/App.vue`、`src-tauri/tauri.conf.json`

- [x] 页面标题、应用头部标题、窗口标题、`productName` 全部 TCHESS → RCHESS（identifier 不变）。
- [x] 窗口默认 1280×960 不变；最小尺寸 1080×900 → 980×720。

## 验证

- [x] `cargo test --workspace`：94 项（93 通过 + 1 忽略），全绿。
- [x] `npm run build`（vue-tsc + vite）通过。
- [x] `npm run tauri dev` 启动正常，窗口标题 RCHESS。
- [x] 内置浏览器 + IPC 桩：棋盘随视口缩放、导航按钮居中、局势图在棋盘下方、两个设置弹窗可开可关。
- [x] 面板重叠检查（DOM 包围盒两两求交）：1000×790、约 797×773（zoom 1.25）、742×720（zoom 1.343）均为 0 重叠。
- [ ] 真实窗口在最小尺寸 980×720 下的完整界面人工核对；真实引擎对弈人工核对。
