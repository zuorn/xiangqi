<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import BookPanel from "./components/BookPanel.vue";
import ChessBoardCanvas from "./components/ChessBoardCanvas.vue";
import EnginePanel from "./components/EnginePanel.vue";
import EvalBar from "./components/EvalBar.vue";
import ManualPanel from "./components/ManualPanel.vue";
import NavBar from "./components/NavBar.vue";
import ScoreChart from "./components/ScoreChart.vue";
import ToolBar from "./components/ToolBar.vue";
import UpdateDialog from "./components/UpdateDialog.vue";
import { useGameStore } from "./stores/game";
import { useEngineStore } from "./stores/engine";
import { useLinkStore } from "./stores/link";
import { useManualStore } from "./stores/manual";
import { useThemeStore } from "./stores/theme";
import { useUpdateStore } from "./stores/update";

const game = useGameStore();
const engine = useEngineStore();
const link = useLinkStore();
const manual = useManualStore();
const theme = useThemeStore();
const updates = useUpdateStore();

const SIDE_MIN = 264;
const SIDE_SPLITTER = 6;
const SIDE_KEY = "ui.sideWidth";

const CHART_MIN = 80;
const ENGINE_MIN = 200;
const MANUAL_MIN = 120;
const CHART_KEY = "ui.chartHeight";
const ENGINE_KEY = "ui.engineHeight";
const MANUAL_KEY = "ui.manualHeight";

function clamp(width: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(width, max)));
}

function sideBounds(): { min: number; max: number } {
  // 上限只由容器实际可用宽度决定：不再写死 560px，也不再给棋盘预留 340px。
  const body = document.querySelector<HTMLElement>(".game-body");
  const bodyW = body?.clientWidth ?? window.innerWidth;
  const max = Math.max(120, bodyW - SIDE_SPLITTER);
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

const sideWidth = ref(clampSide(loadNumber(SIDE_KEY) ?? 320));
const chartHeight = ref<number | null>(loadNumber(CHART_KEY));
const engineHeight = ref<number | null>(
  loadNumber(ENGINE_KEY) != null ? Math.max(ENGINE_MIN, loadNumber(ENGINE_KEY)!) : null
);
const manualHeight = ref<number | null>(
  loadNumber(MANUAL_KEY) != null ? Math.max(MANUAL_MIN, loadNumber(MANUAL_KEY)!) : null
);

const resizing = ref(false);
const rowTarget = ref<"engine" | "manual" | "chart" | null>(null);
let startX = 0;
let startY = 0;
let startSize = 0;

function startResize(e: MouseEvent) {
  resizing.value = true;
  startX = e.clientX;
  startSize = sideWidth.value;
  document.body.classList.add("resizing");
  window.addEventListener("mousemove", onResizeMove);
  window.addEventListener("mouseup", endResize);
  e.preventDefault();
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
}

function measured(selector: string): number {
  return document.querySelector<HTMLElement>(selector)?.getBoundingClientRect().height ?? 0;
}

// 启动时或窗口尺寸变化后，把恢复出来的面板尺寸重新夹到当前可用空间内。
// 这里只修正内存中的显示值，不写回 localStorage：用户拖拽时保存的偏好值应保留，
// 这样窗口之后再放大时面板仍能回到用户设定的尺寸。
function clampAllPanels() {
  sideWidth.value = clampSide(sideWidth.value);

  if (chartHeight.value != null) {
    const colH = document.querySelector<HTMLElement>(".board-col")?.clientHeight ?? 600;
    const max = Math.max(CHART_MIN + 40, colH - 240);
    chartHeight.value = clamp(chartHeight.value, CHART_MIN, max);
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

function startRowResize(target: "engine" | "manual" | "chart", e: MouseEvent) {
  rowTarget.value = target;
  startY = e.clientY;
  startSize =
    target === "engine"
      ? measured(".engine-panel")
      : target === "manual"
        ? measured(".manual-panel")
        : measured(".score-chart");
  document.body.classList.add("resizing-row");
  window.addEventListener("mousemove", onRowResizeMove);
  window.addEventListener("mouseup", endRowResize);
  e.preventDefault();
}

function onRowResizeMove(e: MouseEvent) {
  const target = rowTarget.value;
  if (!target) return;
  const delta = e.clientY - startY;
  if (target === "chart") {
    const col = document.querySelector<HTMLElement>(".board-col");
    const max = Math.max(CHART_MIN + 40, (col?.clientHeight ?? 600) - 240);
    chartHeight.value = clamp(startSize - delta, CHART_MIN, max);
    return;
  }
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
  if (target === "chart") saveNumber(CHART_KEY, chartHeight.value);
  else if (target === "engine") saveNumber(ENGINE_KEY, engineHeight.value);
  else saveNumber(MANUAL_KEY, manualHeight.value);
}

const chartStyle = computed(() =>
  chartHeight.value == null
    ? undefined
    : { flex: "0 0 auto", height: `${chartHeight.value}px` }
);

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
  requestAnimationFrame(clampAllPanels);
});

onBeforeUnmount(() => {
  theme.dispose();
  layoutObserver?.disconnect();
  endResize();
  endRowResize();
});
</script>

<template>
  <main class="game-shell">
    <ToolBar />
    <div class="game-body" :style="{ '--side-w': `${sideWidth}px` }">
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
              :tips="engine.tips"
              @cell-click="game.clickCell"
            />
            <NavBar />
          </div>
        </div>
        <div
          class="row-splitter chart-splitter"
          :class="{ dragging: rowTarget === 'chart' }"
          role="separator"
          aria-orientation="horizontal"
          title="拖动调整局势图高度"
          @mousedown="startRowResize('chart', $event)"
        />
        <ScoreChart :style="chartStyle" />
      </section>
      <div
        class="side-splitter"
        :class="{ dragging: resizing }"
        role="separator"
        aria-orientation="vertical"
        title="拖动调整侧栏宽度"
        @mousedown="startResize"
      />
      <aside class="side-area">
        <EnginePanel :style="engineStyle" />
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
  </main>
</template>
