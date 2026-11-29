# M4b5 导航条贴边 / 等距按钮 / 侧栏可拖拽调宽 实现记录

> **执行记录：** 2026-11-29 完成；`npm run build`（vue-tsc + vite）绿；内置浏览器 + IPC 桩核对导航条贴边/同宽/等距、侧栏拖拽与持久化、棋谱标题行步数。

**目标：** 棋盘下方的导航条始终紧贴棋盘下缘且与棋盘同宽，四个按钮等距铺满；侧栏面板宽度可用分隔条拖拽调整。

**范围：** 导航条布局与按钮排布、回放步数标签移位、侧栏宽度拖拽；不含侧栏各面板高度拖拽，不含新增按钮。

**依赖：** M4b4 自适应布局与弹窗。

## 全局约束

- `src/main/java` 与 `pom.xml` 只读；工具按钮容器根元素 class 保持不变。
- 不执行 git commit / push。

---

## Task 1：导航条贴棋盘下缘、同宽

**Files:**
- Modify: `web/src/styles/base.css`、`web/src/components/NavBar.vue`

- [x] `.board-area` 改为 `align-items: flex-end`，棋盘在剩余空间内底部对齐；`.board-col` 间距 8 → 6px。
- [x] 导航条宽度继续取 `min(100%, var(--board-w, 100%))`，与棋盘缩放宽度一致。
- [x] `.nav-buttons` 宽度 100%，`justify-content: space-evenly`；按钮尺寸 26×24 → 36×26。
- [x] 移除导航条内绝对定位的步数标签及 `.nav-step` 样式。

## Task 2：回放步数移至棋谱标题行

**Files:**
- Modify: `web/src/components/ManualPanel.vue`

- [x] 新增 `stepText` computed：「开始 · 共 N 步」/「第 X / Y 步」。
- [x] 标题行在文件名与关闭按钮之间显示步数（`.step-count`，等宽数字、弱化色）。

## Task 3：侧栏宽度拖拽

**Files:**
- Modify: `web/src/App.vue`、`web/src/styles/base.css`

- [x] 棋盘列与侧栏之间新增 `.side-splitter`（6px 拖拽区，悬停/拖动时中线高亮为 accent 色）。
- [x] `mousedown` 记录起点，`window` 上监听 `mousemove`/`mouseup`；宽度 = 起点宽度 − 水平位移，夹取 264–560px，且不超过 `innerWidth − 340`。
- [x] 拖拽期间 `body.resizing` 强制 `col-resize` 光标；松手移除监听并写入 `localStorage["ui.sideWidth"]`，启动时读取并夹取。
- [x] `.side-area` 改为 `flex: 0 0 var(--side-w, 320px)` + `max-width: calc(100% - 340px)`，保证棋盘列不会被挤出。

## 验证

- [x] `npm run build` 通过。
- [x] 内置浏览器 + IPC 桩：导航条与棋盘同宽（宽度差 0）、间距 6px、按钮中心等距（42px）；步数标签已不在导航条。
- [x] 拖拽：宽度 344 → 464 随手移动，上限 560、下限 264，松手后 `ui.sideWidth=264` 且 `body.resizing` 清除。
- [x] 棋谱标题行显示「第 2 / 3 步」。
- [ ] 真实窗口拖拽手感与最小窗口 980×720 人工核对。
