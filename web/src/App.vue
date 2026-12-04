<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import BookPanel from "./components/BookPanel.vue";
import ChessBoardCanvas from "./components/ChessBoardCanvas.vue";
import EnginePanel from "./components/EnginePanel.vue";
import EvalBar from "./components/EvalBar.vue";
import ImportDialog from "./components/ImportDialog.vue";
import BoardContextMenu from "./components/BoardContextMenu.vue";
import ManualPanel from "./components/ManualPanel.vue";
import NavBar from "./components/NavBar.vue";
import ScoreChart from "./components/ScoreChart.vue";
import SaveShareDialog from "./components/SaveShareDialog.vue";
import SettingsPage from "./components/SettingsPage.vue";
import ToolBar from "./components/ToolBar.vue";
import UpdateDialog from "./components/UpdateDialog.vue";
import { useGameStore } from "./stores/game";
import { useEngineStore } from "./stores/engine";
import { useLinkStore } from "./stores/link";
import { useManualStore } from "./stores/manual";
import { useSettingsStore } from "./stores/settings";
import { useThemeStore } from "./stores/theme";
import { useUpdateStore } from "./stores/update";
import { useViewStore } from "./stores/view";

const game = useGameStore();
const engine = useEngineStore();
const link = useLinkStore();
const manual = useManualStore();
const prefs = useSettingsStore();
const theme = useThemeStore();
const updates = useUpdateStore();
const view = useViewStore();

/** 设置页占满整个窗口，打开时棋局保持原状 */
const settingsOpen = ref(false);
/** 保存 / 分享弹窗 */
const saveOpen = ref(false);
/** 保存按钮的屏幕位置，弹窗锚定在其下方 */
const saveAnchor = ref<DOMRect | undefined>(undefined);
/** 导入棋谱弹窗 */
const importOpen = ref(false);
/** 导入按钮的屏幕位置，弹窗锚定在其下方 */
const importAnchor = ref<DOMRect | undefined>(undefined);
/** 棋盘右键菜单位置 */
const ctxPos = ref<{ x: number; y: number } | undefined>(undefined);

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

function openContextMenu(x: number, y: number) {
  ctxPos.value = { x, y };
}

function closeContextMenu() {
  ctxPos.value = undefined;
}
/** 打开设置页时落在哪个分组：工具栏进来默认棋盘，面板浮层进来直接引擎 */
const settingsTab = ref<"board" | "engine" | "link" | "about">("board");

function openSettings(tab: "board" | "engine" | "link" | "about" = "board") {
  settingsTab.value = tab;
  settingsOpen.value = true;
}

/** 棋盘上的引擎提示箭头按设置页开关过滤 */
const boardTips = computed(() => (prefs.board.tips ? engine.tips : []));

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

const SIDE_MIN = 264;
/** 棋盘列与侧栏之间那条 8px 分隔条的实际宽度 */
const SIDE_SPLITTER = 8;
/** 拖动侧栏时给棋盘列留的最小宽度（棋盘 + 评估条），避免把棋盘压成细条 */
const BOARD_MIN = 340;
const SIDE_DEFAULT = 320;
const SIDE_KEY = "ui.sideWidth";
/** 记录侧栏宽度是“自动贴合棋盘”还是用户拖动后固定下来的 */
const SIDE_MODE_KEY = "ui.sideMode";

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

function clampSide(width: number): number {
  const { min, max } = sideBounds();
  return clamp(width, min, max);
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

const storedSide = loadNumber(SIDE_KEY);
/** 侧栏宽度：自动贴合棋盘（棋盘右缘与面板之间只留 8px）是默认；
    用户拖动后变成固定值并记住，双击分隔条回到自动模式。 */
const sideAuto = ref(
  localStorage.getItem(SIDE_MODE_KEY) !== "fixed" || storedSide == null
);
const sideWidth = ref(clampSide(storedSide ?? SIDE_DEFAULT));
const engineHeight = ref<number | null>(
  loadNumber(ENGINE_KEY) != null ? Math.max(ENGINE_MIN, loadNumber(ENGINE_KEY)!) : null
);
const manualHeight = ref<number | null>(
  loadNumber(MANUAL_KEY) != null ? Math.max(MANUAL_MIN, loadNumber(MANUAL_KEY)!) : null
);

const resizing = ref(false);
const rowTarget = ref<"engine" | "manual" | null>(null);
let startX = 0;
let startY = 0;
let startSize = 0;

function startResize(e: MouseEvent) {
  resizing.value = true;
  startX = e.clientX;
  sideAuto.value = false;
  startSize = sideWidth.value;
  document.body.classList.add("resizing");
  window.addEventListener("mousemove", onResizeMove);
  window.addEventListener("mouseup", endResize);
  e.preventDefault();
}

/** 自动模式：把侧栏宽度算成“容器宽度 − 棋盘块宽 − 8px 分隔条”，
    这样棋盘右缘正好贴住面板，评估条左缘贴住窗口左侧留白。 */
function fitSideToBoard() {
  const body = document.querySelector<HTMLElement>(".game-body");
  if (!body) return;
  // 棋盘能用的最大宽度（相当于面板收到最窄时），作为自动模式下的宽度上限：
  // 不能直接用当前棋盘列宽度，否则棋盘一旦占满列宽，窗口变高时棋盘就再也长不大了。
  // 纯净模式没有侧栏，可用宽度就是整行宽度。
  body.style.setProperty(
    "--board-avail-w",
    `${view.pure ? body.clientWidth : body.clientWidth - SIDE_MIN - SIDE_SPLITTER}px`
  );
  if (view.pure || !sideAuto.value) return;
  const block = document.querySelector<HTMLElement>(".board-block");
  const bodyW = body.clientWidth;
  const blockW = block?.offsetWidth ?? 0;
  // 棋盘还没渲染出来时不动侧栏，免得先撑到最大再缩回来
  if (!bodyW || blockW < 240) return;
  const { min, max } = sideBounds();
  const next = clamp(bodyW - blockW - SIDE_SPLITTER, min, max);
  // 变化小于 2px 就不重设，避免 ResizeObserver 反复触发时抖动
  if (Math.abs(next - sideWidth.value) >= 2) sideWidth.value = next;
}

function onResizeMove(e: MouseEvent) {
  sideWidth.value = clampSide(startSize - (e.clientX - startX));
}

function endResize() {
  if (!resizing.value) return;
  resizing.value = false;
  document.body.classList.remove("resizing");
  window.removeEventListener("mousemove", onResizeMove);
  window.removeEventListener("mouseup", endResize);
  saveNumber(SIDE_KEY, sideWidth.value);
  localStorage.setItem(SIDE_MODE_KEY, "fixed");
}

/** 双击分隔条：侧栏回到自动贴合棋盘的宽度 */
function resetSideWidth() {
  sideAuto.value = true;
  saveNumber(SIDE_KEY, null);
  localStorage.removeItem(SIDE_MODE_KEY);
  fitSideToBoard();
}

function measured(selector: string): number {
  return document.querySelector<HTMLElement>(selector)?.getBoundingClientRect().height ?? 0;
}

// 启动时或窗口尺寸变化后，把恢复出来的面板尺寸重新夹到当前可用空间内。
// 这里只修正内存中的显示值，不写回 localStorage：用户拖拽时保存的偏好值应保留，
// 这样窗口之后再放大时面板仍能回到用户设定的尺寸。
function clampAllPanels() {
  if (view.pure) {
    // 纯净模式下侧栏不可见，量到的面板高度是 0：只刷新棋盘可用宽度，
    // 面板尺寸留到退出纯净模式后再夹，避免把用户调好的高度压扁。
    fitSideToBoard();
    return;
  }
  if (sideAuto.value) {
    fitSideToBoard();
  } else {
    sideWidth.value = clampSide(sideWidth.value);
  }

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

// 切换纯净模式会改变棋盘可用空间（侧栏收起/恢复）：
// --board-avail-w 只用容器宽度推算，先写好，棋盘下一次自适应就能拿到新上限；
// 侧栏宽度与面板高度要等布局生效后再量，放到下一帧。
watch(
  () => view.pure,
  (pure) => {
    const body = document.querySelector<HTMLElement>(".game-body");
    if (body) {
      body.style.setProperty(
        "--board-avail-w",
        `${pure ? body.clientWidth : body.clientWidth - SIDE_MIN - SIDE_SPLITTER}px`
      );
    }
    requestAnimationFrame(clampAllPanels);
  }
);

onMounted(() => {
  theme.init();
  void game.load();
  void link.init();
  void updates.init();
  const body = document.querySelector<HTMLElement>(".game-body");
  if (body) {
    layoutObserver = new ResizeObserver(() => requestAnimationFrame(clampAllPanels));
    layoutObserver.observe(body);
  }
  // 棋盘尺寸随窗口高度变化，棋盘块一变就重算自动模式的侧栏宽度
  const block = document.querySelector<HTMLElement>(".board-block");
  if (block) {
    boardObserver = new ResizeObserver(() => requestAnimationFrame(fitSideToBoard));
    boardObserver.observe(block);
  }
  requestAnimationFrame(clampAllPanels);
});

onBeforeUnmount(() => {
  theme.dispose();
  layoutObserver?.disconnect();
  boardObserver?.disconnect();
  endResize();
  endRowResize();
});
</script>

<template>
  <main class="game-shell" :class="{ pure: view.pure }">
    <ToolBar
      @open-settings="openSettings('board')"
      @open-save="openSavePanel"
      @open-import="openImport"
    />    <div
      class="game-body"
      :class="{ 'side-auto': sideAuto }"
      :style="{ '--side-w': `${sideWidth}px` }"
    >
      <section class="board-col">
        <div class="board-area">
          <div class="board-block">
            <EvalBar />
            <ChessBoardCanvas
              v-if="game.ready"
              :rows="game.rows"
              :selected="game.selected"
              :last-step="game.lastStep"
              :flipped="game.flipped"
              :tips="boardTips"
              :animate="prefs.board.animate"
              :animate-speed="prefs.board.animateSpeed"
              :last-move-mark="prefs.board.lastMoveMark"
              :selection-style="prefs.board.selectionStyle"
              :show-threat="prefs.board.showThreat"
              :threatened="threatened"
              :ring-speed="prefs.board.ringSpeed"
              :board-skin="prefs.skin.board"
              :piece-skin="prefs.skin.piece"
              @cellClick="game.clickCell"
              @contextMenu="openContextMenu"            />
            <NavBar />
          </div>
        </div>
        <ScoreChart />
      </section>
      <div
        class="side-splitter"
        :class="{ dragging: resizing }"
        role="separator"
        aria-orientation="vertical"
        title="拖动调整侧栏宽度（双击复位）"
        @mousedown="startResize"
        @dblclick="resetSideWidth"
      />
      <aside class="side-area">
        <EnginePanel :style="engineStyle" @open-settings="openSettings('engine')" />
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
      </aside>
    </div>
    <UpdateDialog v-if="updates.open" @close="updates.close()" />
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
    <SettingsPage v-if="settingsOpen" :initial-tab="settingsTab" @close="settingsOpen = false" />
  </main>
</template>










