<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import AssistPrompt from "./components/AssistPrompt.vue";
import BookPanel from "./components/BookPanel.vue";
import ChessBoardCanvas from "./components/ChessBoardCanvas.vue";
import EditPanel from "./components/EditPanel.vue";
import EditTray from "./components/EditTray.vue";
import EnginePanel from "./components/EnginePanel.vue";
import EvalBar from "./components/EvalBar.vue";
import ImportDialog from "./components/ImportDialog.vue";
import BoardContextMenu from "./components/BoardContextMenu.vue";
import ManualPanel from "./components/ManualPanel.vue";
import NavBar from "./components/NavBar.vue";
import NoEngineDialog from "./components/NoEngineDialog.vue";
import ReviewPanel from "./components/ReviewPanel.vue";
import PuzzlePage from "./components/PuzzlePage.vue";
import ScoreChart from "./components/ScoreChart.vue";
import SaveShareDialog from "./components/SaveShareDialog.vue";
import SettingsPage from "./components/SettingsPage.vue";
import ShortcutsDialog from "./components/ShortcutsDialog.vue";
import SideNav from "./components/SideNav.vue";
import ToolBar from "./components/ToolBar.vue";
import UpdateDialog from "./components/UpdateDialog.vue";
import { useGameStore } from "./stores/game";
import { useEditStore } from "./stores/edit";
import { useEngineStore } from "./stores/engine";
import { useLinkStore } from "./stores/link";
import { useManualStore } from "./stores/manual";
import { usePageStore, PAGE_TITLES, type PageId } from "./stores/page";
import { useReviewStore } from "./stores/review";
import { useLiveReviewStore } from "./stores/liveReview";
import { useSettingsStore } from "./stores/settings";
import { useThemeStore } from "./stores/theme";
import { useUpdateStore } from "./stores/update";
import { useViewStore } from "./stores/view";
import { attachShortcuts } from "./services/shortcutDispatcher";
import { registerShortcutHandler, unregisterShortcutHandler } from "./services/shortcuts";
import { inTauri, ipc } from "./services/ipc";

const game = useGameStore();
const edit = useEditStore();
const engine = useEngineStore();
const link = useLinkStore();
const manual = useManualStore();
const prefs = useSettingsStore();
const theme = useThemeStore();
const updates = useUpdateStore();
const view = useViewStore();
const page = usePageStore();
const review = useReviewStore();
const liveReview = useLiveReviewStore();

/** 棋盘角标：复盘结果优先；没在复盘时显示「刚走这一手」的即时评分 */
const boardGlyph = computed(() => review.glyph ?? liveReview.glyph);

/** 占位页标题：对弈 / 棋盘库还没做，只把入口先摆出来 */
const pageTitle = computed(() => PAGE_TITLES[page.current]);
/** 设置页占满整个窗口，打开时棋局保持原状 */
const settingsOpen = ref(false);
/** 保存 / 分享弹窗 */
const saveOpen = ref(false);
/** 快捷键一览弹窗（按「?」在页面中央弹出） */
const shortcutsOpen = ref(false);
/** 尚未添加引擎的引导弹窗：无引擎时点执红 / 执黑 / 分析 / 出着弹出 */
const noEngineOpen = ref(false);
/** 保存按钮的屏幕位置，弹窗锚定在其下方 */
const saveAnchor = ref<DOMRect | undefined>(undefined);
/** 导入棋谱弹窗 */
const importOpen = ref(false);
/** 导入按钮的屏幕位置，弹窗锚定在其下方 */
const importAnchor = ref<DOMRect | undefined>(undefined);
/** 棋盘右键菜单位置 */
const ctxPos = ref<{ x: number; y: number } | undefined>(undefined);
/** 内容区实际宽度：摆棋时用来判断功能按钮放右边还是放下边 */
const bodyWidth = ref(0);
const EDIT_WIDE_MIN = 800;
const editWide = computed(() => bodyWidth.value >= EDIT_WIDE_MIN);

/** 摆棋模式下棋盘渲染正在编辑的局面，而不是棋局本身 */
const boardRows = computed(() => (edit.active ? edit.rows : game.rows));
const boardSelected = computed(() => (edit.active ? null : game.selected));
const boardLastStep = computed(() => (edit.active ? null : game.lastStep));
const boardReady = computed(() => game.ready || edit.active);

function openSavePanel(anchor?: DOMRect) {
  saveAnchor.value = anchor;
  saveOpen.value = true;
}

function closeSavePanel() {
  saveOpen.value = false;
  saveAnchor.value = undefined;
}

function openImport(anchor?: DOMRect) {
  importAnchor.value = anchor;
  importOpen.value = true;
}

function closeImport() {
  importOpen.value = false;
  importAnchor.value = undefined;
}

function openContextMenu(x: number, y: number, cellX?: number, cellY?: number) {
  // 摆棋时右键就是「拿走这颗子」，不再弹菜单
  if (edit.active) {
    if (cellX != null && cellY != null) edit.removeCell(cellX, cellY);
    return;
  }
  ctxPos.value = { x, y };
}

function closeContextMenu() {
  ctxPos.value = undefined;
}

/** 棋盘点击：摆棋模式交给编辑状态，正常模式走棋 */
function onCellClick(x: number, y: number) {
  if (edit.active) {
    edit.clickCell(x, y);
    return;
  }
  game.clickCell(x, y);
}

/** 新局：断开连线、关闭棋谱面板后重开一局（与工具栏「新局」同一套流程） */
async function restartGame() {
  if (link.running) await link.stop();
  manual.close();
  await game.restart();
}

/** 工具栏「编辑」：进入摆棋模式要先停引擎与连线，避免两侧同时改局面 */
async function toggleEdit() {
  if (edit.active) {
    await applyEdit();
    return;
  }
  await engine.stop(false);
  if (link.running) await link.stop();
  manual.close();
  ctxPos.value = undefined;
  edit.start(game.rows, game.redGo);
  requestAnimationFrame(clampAllPanels);
}

/** 「取消」摆棋：直接退出编辑，不动当前棋局 */
function cancelEdit() {
  edit.cancel();
  ctxPos.value = undefined;
  requestAnimationFrame(clampAllPanels);
}

/** 摆棋时按 Esc 等同「取消」：静默退回原局面，不弹确认 */
function onEditKeydown(e: KeyboardEvent) {
  if (!edit.active || e.key !== "Escape" || e.defaultPrevented) return;
  // 弹窗 / 设置页有自己的 Esc 语义，先让给它们
  if (settingsOpen.value || saveOpen.value || importOpen.value || shortcutsOpen.value || updates.open) return;
  const target = e.target;
  if (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT")
  ) {
    return;
  }
  e.preventDefault();
  cancelEdit();
}

/** 完成摆棋：把摆好的局面载入棋局（历史、评分都从这一步重新开始） */
async function applyEdit() {
  if (!edit.kingsOk) {
    edit.notice = "局面里必须有且只有一枚帅和一枚将";
    return;
  }
  const fen = edit.fen;
  edit.cancel();
  await engine.stop(false);
  await game.load(fen);
  requestAnimationFrame(clampAllPanels);
}
/** 打开设置页时落在哪个分组：工具栏进来默认棋盘，面板浮层进来直接引擎 */
const settingsTab = ref<"board" | "engine" | "link" | "about" | "shortcuts" | "sound">("board");

function openSettings(tab: "board" | "engine" | "link" | "about" | "shortcuts" | "sound" = "board") {
  settingsTab.value = tab;
  settingsOpen.value = true;
}

/** 左侧栏点页面入口：从设置页点也直接切到目标页 */
function goPage(id: PageId) {
  settingsOpen.value = false;
  page.select(id);
}

/** 快捷键一览 → 修改快捷键：收起弹窗，直接落到设置页的「键盘快捷键」分组 */
function editShortcuts() {
  shortcutsOpen.value = false;
  openSettings("shortcuts");
}

/** 左侧栏底部的设置入口：设置现在也是一个页面，再点一次退回原页面 */
function toggleSettings() {
  if (settingsOpen.value) {
    settingsOpen.value = false;
    return;
  }
  openSettings("board");
}

/** 棋盘上的引擎提示箭头：既受设置页开关控制，也只在分析真正开着时才显示。
 *  停下分析保留的最后一批 tips 不再画到棋盘上，做到「开了分析才有箭头」。 */
const boardTips = computed(() =>
  prefs.board.tips && engine.analyzing ? engine.tips : []
);

/** 威胁提示：按设置页开关拉取当前局面被攻击到的己方棋子坐标 */
const threatened = computed(() => {
  if (!prefs.board.showThreat) return [];
  return Object.keys(game.threatMap).map((k) => {
    const [x, y] = k.split(",").map(Number);
    return { x, y };
  });
});

watch(
  () => [game.fen, game.rows, prefs.board.showThreat] as const,
  () => {
    if (prefs.board.showThreat) void game.refreshThreats();
    else game.threatMap = {};
  },
  { immediate: true, deep: true }
);

/** 落点提示：选中棋子后标出可走位置与「走进去会被吃」的点 */
const moveHints = computed(() =>
  edit.active || !prefs.board.moveHints ? [] : game.hints
);

watch(
  () => [game.selected?.x ?? -1, game.selected?.y ?? -1, game.fen, prefs.board.moveHints] as const,
  () => {
    if (prefs.board.moveHints) void game.refreshHints();
    else {
      game.hints = [];
      game.hintKey = "";
    }
  },
  { immediate: true }
);

const SIDE_MIN = 264;
/** 棋盘列与侧栏之间那条 8px 分隔条的实际宽度 */
const SIDE_SPLITTER = 8;
/** 拖动侧栏时给棋盘列留的最小宽度（棋盘 + 评估条），避免把棋盘压成细条 */
const BOARD_MIN = 340;

const ENGINE_MIN = 200;
const MANUAL_MIN = 120;
const ENGINE_KEY = "ui.engineHeight";
const MANUAL_KEY = "ui.manualHeight";

function clamp(width: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(width, max)));
}

function sideBounds(): { min: number; max: number } {
  // 上限由容器实际可用宽度决定，同时给棋盘列留出 BOARD_MIN，
  // 这样侧栏可以拉宽，但棋盘不会被压到看不见。
  const body = document.querySelector<HTMLElement>(".game-body");
  const bodyW = body?.clientWidth ?? window.innerWidth;
  const max = Math.max(160, bodyW - BOARD_MIN);
  // 窗口被拖得很窄时，下限跟着收缩，避免侧栏把棋盘列挤出可视区
  return { min: Math.min(SIDE_MIN, max), max };
}

function loadNumber(key: string): number | null {
  const stored = Number(localStorage.getItem(key));
  return Number.isFinite(stored) && stored > 0 ? stored : null;
}

function saveNumber(key: string, value: number | null) {
  if (value == null) {
    localStorage.removeItem(key);
  } else {
    localStorage.setItem(key, String(value));
  }
}

/** 侧栏宽度：始终由布局算出——「整行宽度 − 棋盘块宽度 − 8px 分隔条」，
    面板左缘永远贴住棋盘右缘，用户拖动也无法把它们分开。 */
const sideWidth = ref(SIDE_MIN);
const engineHeight = ref<number | null>(
  loadNumber(ENGINE_KEY) != null ? Math.max(ENGINE_MIN, loadNumber(ENGINE_KEY)!) : null
);
const manualHeight = ref<number | null>(
  loadNumber(MANUAL_KEY) != null ? Math.max(MANUAL_MIN, loadNumber(MANUAL_KEY)!) : null
);

const rowTarget = ref<"engine" | "manual" | null>(null);
let startY = 0;
let startSize = 0;

/** 把侧栏宽度算成“容器宽度 − 棋盘块宽 − 8px 分隔条”，
    这样棋盘右缘正好贴住面板，评估条左缘贴住窗口左侧留白。
    窗口变宽：多出来的宽度全部给右侧面板（棋盘已经按高度长到最大，不再变宽）；
    窗口变窄：先压缩右侧面板，面板压到下限后棋盘才开始缩小（--board-avail-w 控制）。
    面板与棋盘之间永远只隔 8px，无法被拖开。 */
/** 只在值真的变化时才写 CSS 变量：无条件写会让布局整体重排，
    把挂在 .game-body / .board-block 上的 ResizeObserver 反复唤醒，
    一次窗口拖动就变成好几轮「重算 → 重排 → 再重算」。 */
function setVarIfChanged(el: HTMLElement | null, name: string, value: string) {
  if (!el || !value) return;
  if (el.style.getPropertyValue(name) === value) return;
  el.style.setProperty(name, value);
}

/** 右侧面板是否收起：纯净模式（不在摆棋时）、以及摆棋但窗口窄到按钮挪到棋盘下方 */
const sideCollapsed = computed(
  () => (view.pure && !edit.active) || (edit.active && !editWide.value)
);

function fitSideToBoard() {
  const body = document.querySelector<HTMLElement>(".game-body");
  // 停在占位页时棋盘区被收起，宽高都是 0：量下去只会把宽度写成 0px
  if (!body || !body.clientWidth) return;
  if (!bodyWidth.value) bodyWidth.value = body.clientWidth;
  // 没有右侧面板的情况：纯净模式（且没在摆棋）、以及摆棋时功能按钮已经挪到棋盘下方的窄窗口。
  // 这时棋盘可以用掉整行宽度；纯净模式下摆棋时右侧面板要留着，见 sideCollapsed。
  const noSide = sideCollapsed.value;
  // 棋盘能用的最大宽度（相当于面板收到最窄时），作为宽度上限：
  // 不能直接用当前棋盘列宽度，否则棋盘一旦占满列宽，窗口变高时棋盘就再也长不大了。
  setVarIfChanged(
    body,
    "--board-avail-w",
    `${noSide ? body.clientWidth : body.clientWidth - SIDE_MIN - SIDE_SPLITTER}px`
  );
  if (noSide) return;
  const block = document.querySelector<HTMLElement>(".board-block");
  const bodyW = body.clientWidth;
  const blockW = block?.offsetWidth ?? 0;
  // 棋盘还没渲染出来时不动侧栏，免得先撑到最大再缩回来
  if (!bodyW || blockW < 240) return;
  const { min, max } = sideBounds();
  // 面板宽度恒等于「整行宽度 − 棋盘块宽度 − 8px 分隔条」：
  // 窗口拉宽时多出来的宽度全部给面板，窄下去时先收面板，不会把两者分开。
  const free = Math.max(min, bodyW - blockW - SIDE_SPLITTER);
  const next = Math.min(max, free);
  // 变化小于 2px 就不重设，避免 ResizeObserver 反复触发时抖动
  if (Math.abs(next - sideWidth.value) >= 2) sideWidth.value = next;
}

function measured(selector: string): number {
  return document.querySelector<HTMLElement>(selector)?.getBoundingClientRect().height ?? 0;
}

// 启动时或窗口尺寸变化后，把恢复出来的面板尺寸重新夹到当前可用空间内。
// 这里只修正内存中的显示值，不写回 localStorage：用户拖拽时保存的偏好值应保留，
// 这样窗口之后再放大时面板仍能回到用户设定的尺寸。
function clampAllPanels() {
  const body = document.querySelector<HTMLElement>(".game-body");
  // 占位页把棋盘区收起来了（宽度 0），这时量到的尺寸都不可信，
  // 直接跳过；回到分析页时再统一重算。
  if (!body || !body.clientWidth) return;
  bodyWidth.value = body.clientWidth;
  if (view.pure || edit.active) {
    // 纯净模式 / 摆棋模式：右侧面板要么收起、要么换成摆棋控件，
    // 只刷新棋盘可用宽度，引擎与棋谱面板的高度留到退出后再夹。
    fitSideToBoard();
    return;
  }
  fitSideToBoard();

  const sideH = document.querySelector<HTMLElement>(".side-area")?.clientHeight ?? 600;
  if (engineHeight.value != null) {
    engineHeight.value = clamp(
      engineHeight.value,
      ENGINE_MIN,
      Math.max(ENGINE_MIN + 40, sideH - 220)
    );
  }
  if (manualHeight.value != null) {
    const used = engineHeight.value ?? measured(".engine-panel");
    const max = Math.max(MANUAL_MIN + 40, sideH - used - 160);
    manualHeight.value = clamp(manualHeight.value, MANUAL_MIN, max);
  }
}

function startRowResize(target: "engine" | "manual", e: MouseEvent) {
  rowTarget.value = target;
  startY = e.clientY;
  startSize = target === "engine" ? measured(".engine-panel") : measured(".manual-panel");
  document.body.classList.add("resizing-row");
  window.addEventListener("mousemove", onRowResizeMove);
  window.addEventListener("mouseup", endRowResize);
  e.preventDefault();
}

function onRowResizeMove(e: MouseEvent) {
  const target = rowTarget.value;
  if (!target) return;
  const delta = e.clientY - startY;
  const side = document.querySelector<HTMLElement>(".side-area");
  const sideH = side?.clientHeight ?? 600;
  if (target === "engine") {
    const max = Math.max(ENGINE_MIN + 40, sideH - 220);
    engineHeight.value = clamp(startSize + delta, ENGINE_MIN, max);
  } else {
    const used = engineHeight.value ?? measured(".engine-panel");
    const max = Math.max(MANUAL_MIN + 40, sideH - used - 160);
    manualHeight.value = clamp(startSize + delta, MANUAL_MIN, max);
  }
}

function endRowResize() {
  const target = rowTarget.value;
  if (!target) return;
  rowTarget.value = null;
  document.body.classList.remove("resizing-row");
  window.removeEventListener("mousemove", onRowResizeMove);
  window.removeEventListener("mouseup", endRowResize);
  if (target === "engine") saveNumber(ENGINE_KEY, engineHeight.value);
  else saveNumber(MANUAL_KEY, manualHeight.value);
}

const engineStyle = computed(() =>
  engineHeight.value == null
    ? undefined
    : { flex: "0 0 auto", height: `${engineHeight.value}px` }
);

const manualStyle = computed(() =>
  manualHeight.value == null
    ? undefined
    : {
        flex: "0 0 auto",
        height: `${manualHeight.value}px`,
        "--manual-list-max": "none"
      }
);

let layoutObserver: ResizeObserver | null = null;
let boardObserver: ResizeObserver | null = null;
// 观察者回调会在一帧内来好几次，这里合并成一帧一次，避免同一帧里反复量布局。
let layoutRaf = 0;
let sideRaf = 0;

function scheduleLayout() {
  if (layoutRaf) return;
  layoutRaf = requestAnimationFrame(() => {
    layoutRaf = 0;
    clampAllPanels();
  });
}

function scheduleSide() {
  if (sideRaf) return;
  sideRaf = requestAnimationFrame(() => {
    sideRaf = 0;
    fitSideToBoard();
  });
}

// 切换纯净模式会改变棋盘可用空间（侧栏收起/恢复）：
// --board-avail-w 只用容器宽度推算，先写好，棋盘下一次自适应就能拿到新上限；
// 侧栏宽度与面板高度要等布局生效后再量，放到下一帧。
watch(
  () => view.pure,
  (pure) => {
    const body = document.querySelector<HTMLElement>(".game-body");
    if (body) {
      // 纯净模式、且没在摆棋时侧栏才是收起的；纯净下摆棋要留出右侧面板
      const collapsed = pure && !edit.active;
      setVarIfChanged(
        body,
        "--board-avail-w",
        `${collapsed ? body.clientWidth : body.clientWidth - SIDE_MIN - SIDE_SPLITTER}px`
      );
    }
    requestAnimationFrame(clampAllPanels);
  }
);

// 切换页面：占位页收起棋盘，回到分析页时棋盘可用宽度与侧栏尺寸都要重新量一遍。
// 放在下一帧，等布局真正恢复后再算，否则会拿到 0 宽。
watch(
  [() => page.current, settingsOpen],
  () => requestAnimationFrame(clampAllPanels)
);

// 进出摆棋模式、或摆棋控件在右/在下之间切换时，棋盘可用宽度会变，重新量一遍
watch(
  [() => edit.active, () => editWide.value],
  () => requestAnimationFrame(clampAllPanels)
);

let detachShortcuts: (() => void) | null = null;

onMounted(() => {
  theme.init();
  // 窗口在 Rust 侧启动时是隐藏的，尺寸/位置已恢复好：等主题和背景这一帧画出来，
  // 再让窗口显示，避免先看到默认尺寸的窗口、再跳到上次关闭时的大小。
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (inTauri()) void ipc.uiReady().catch(() => {});
    })
  );
  void game.load();
  void link.init();
  void updates.init();

  // 页面层动作接进快捷键注册表：导入 / 保存 / 摆棋 / 快捷键一览都需要弹窗或页面闭环
  registerShortcutHandler("game.new", restartGame);
  registerShortcutHandler("game.import", () => openImport());
  registerShortcutHandler("game.save", () => openSavePanel());
  registerShortcutHandler("game.edit", toggleEdit);
  // 「?」在页面中央弹快捷键一览，不再直接跳设置页
  registerShortcutHandler("help.shortcuts", () => {
    shortcutsOpen.value = true;
  });
  detachShortcuts = attachShortcuts({
    isActive: () =>
      page.current === "analysis" &&
      !settingsOpen.value &&
      !saveOpen.value &&
      !importOpen.value &&
      !shortcutsOpen.value &&
      !updates.open
  });
  // 摆棋模式的 Esc 取消：单独挂一层，右侧面板与棋盘下方两种摆棋布局都生效
  window.addEventListener("keydown", onEditKeydown);

  const body = document.querySelector<HTMLElement>(".game-body");
  if (body) {
    layoutObserver = new ResizeObserver(() => scheduleLayout());
    layoutObserver.observe(body);
  }
  // 棋盘尺寸随窗口高度变化，棋盘块一变就重算自动模式的侧栏宽度
  const block = document.querySelector<HTMLElement>(".board-block");
  if (block) {
    boardObserver = new ResizeObserver(() => scheduleSide());
    boardObserver.observe(block);
  }
  requestAnimationFrame(clampAllPanels);
});

onBeforeUnmount(() => {
  theme.dispose();
  layoutObserver?.disconnect();
  boardObserver?.disconnect();
  endRowResize();
  detachShortcuts?.();
  window.removeEventListener("keydown", onEditKeydown);
  ["game.new", "game.import", "game.save", "game.edit", "help.shortcuts"].forEach(
    unregisterShortcutHandler
  );
});
</script>

<template>
  <main class="game-shell" :class="{ pure: view.pure, editing: edit.active }">
    <SideNav
      :settings-open="settingsOpen"
      @navigate="goPage"
      @open-settings="toggleSettings"
      @need-engine="noEngineOpen = true"
    />

    <div class="game-main">
      <ToolBar
        v-show="page.current === 'analysis' && !settingsOpen"
        :save-open="saveOpen"
        :import-open="importOpen"
        :editing="edit.active"
        :pure="view.pure"
        @open-settings="openSettings('board')"
        @open-save="openSavePanel"
        @open-import="openImport"
        @toggle-edit="toggleEdit"
        @need-engine="noEngineOpen = true"
      />
      <div
        v-show="page.current === 'analysis' && !settingsOpen"
        class="game-body side-auto"
        :class="{ editing: edit.active, 'edit-narrow': edit.active && !editWide }"
        :style="{ '--side-w': `${sideWidth}px` }"
      >
        <section class="board-col">
          <div class="board-area">
            <div class="board-block">
              <EvalBar />
              <ChessBoardCanvas
                v-if="boardReady"
                :rows="boardRows"
                :selected="boardSelected"
                :last-step="boardLastStep"
                :flipped="game.flipped"
                :mirrored="view.mirrored"
                :tips="edit.active ? [] : boardTips"
                :editing="edit.active"
                :animate-speed="prefs.board.animateSpeed"
                :last-move-mark="prefs.board.lastMoveMark"
                :selection-style="prefs.board.selectionStyle"
                :show-threat="prefs.board.showThreat"
                :show-coords="prefs.board.coords"
                :threatened="edit.active ? [] : threatened"
                :move-hints="moveHints"
                :ring-speed="prefs.board.ringSpeed"
                :halo-strength="prefs.board.haloStrength"
                :halo-width="prefs.board.haloWidth"
                :sketch-arrows="prefs.board.sketchArrows"
                :sketch-color="prefs.board.sketchColor"
                :sketch-width="prefs.board.sketchWidth"
                :glyph="boardGlyph"
                :board-skin="prefs.skin.board"
                :piece-skin="prefs.skin.piece"
                @cellClick="onCellClick"
                @contextMenu="openContextMenu"
              />
              <NavBar />
            </div>
          </div>
          <div v-if="edit.active" class="edit-dock">
            <EditTray />
            <EditPanel v-if="!editWide" variant="dock" />
          </div>
          <ScoreChart v-show="!edit.active" />
        </section>
        <div v-if="!edit.active || editWide" class="side-splitter" aria-hidden="true" />
        <aside v-if="!edit.active || editWide" class="side-area">
          <EditPanel
            v-if="edit.active"
            variant="side"
            @finish="applyEdit"
            @cancel="cancelEdit"
          />
          <template v-else>
            <EnginePanel
              v-show="!review.open"
              :style="engineStyle"
              @open-settings="openSettings('engine')"
            />
            <ReviewPanel v-if="review.open" :style="engineStyle" />
            <div
              class="row-splitter"
              :class="{ dragging: rowTarget === 'engine' }"
              role="separator"
              aria-orientation="horizontal"
              title="拖动调整引擎面板高度"
              @mousedown="startRowResize('engine', $event)"
            />
            <ManualPanel :style="manualStyle" />
            <div
              v-show="!manual.open"
              class="row-splitter"
              :class="{ dragging: rowTarget === 'manual' }"
              role="separator"
              aria-orientation="horizontal"
              title="拖动调整棋谱面板高度"
              @mousedown="startRowResize('manual', $event)"
            />
            <BookPanel v-show="!manual.open" />
          </template>
        </aside>
      </div>

      <!-- 题库：独立的棋盘 + 题目列表，占满内容区 -->
      <PuzzlePage v-if="page.current === 'puzzle' && !settingsOpen" />

      <!-- 对弈 / 棋盘库还没有做：先把入口占住，避免切过去是空白窗口 -->
      <section
        v-if="(page.current === 'play' || page.current === 'library') && !settingsOpen"
        class="page-placeholder"
      >
        <h2 class="page-placeholder-title">{{ pageTitle }}</h2>
        <p class="page-placeholder-hint">{{ pageTitle }}页面还没开工，后续版本补上。</p>
        <button class="page-placeholder-back" type="button" @click="goPage('analysis')">
          返回分析
        </button>
      </section>

      <!-- 设置页和普通页面一样占内容区，左侧导航栏保持可见 -->
      <SettingsPage v-if="settingsOpen" :initial-tab="settingsTab" @close="settingsOpen = false" />
    </div>

    <UpdateDialog v-if="updates.open" @close="updates.close()" />
    <AssistPrompt />
    <ShortcutsDialog v-if="shortcutsOpen" @close="shortcutsOpen = false" @edit="editShortcuts" />
    <NoEngineDialog
      v-if="noEngineOpen"
      @close="noEngineOpen = false"
      @open-settings="noEngineOpen = false; openSettings('engine')"
    />
    <SaveShareDialog v-if="saveOpen" :anchor="saveAnchor" @close="closeSavePanel" />
    <ImportDialog v-if="importOpen" :anchor="importAnchor" @close="closeImport" />
    <BoardContextMenu
      v-if="ctxPos"
      :x="ctxPos.x"
      :y="ctxPos.y"
      @close="closeContextMenu"
      @save="openSavePanel"
      @import="openImport"
      @export="openSavePanel"
    />
  </main>
</template>

<style scoped>
.page-placeholder {
  flex: 1 1 auto;
  min-height: 0;
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  color: var(--fg-dim);
}

.page-placeholder-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: 2px;
  color: var(--fg);
}

.page-placeholder-hint {
  margin: 0;
  font-size: 13px;
}

.page-placeholder-back {
  margin-top: 4px;
  padding: 5px 14px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.page-placeholder-back:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}
</style>







