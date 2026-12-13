<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useEngineStore } from "../stores/engine";
import { useGameStore } from "../stores/game";
import { useLinkStore } from "../stores/link";
import { useManualStore } from "../stores/manual";
import { toChineseNumerals } from "../utils/notation";

const emit = defineEmits<{
  (e: "open-settings"): void;
  (e: "open-save", anchor?: DOMRect): void;
  (e: "open-import", anchor?: DOMRect): void;
  (e: "toggle-edit"): void;
  (e: "need-engine"): void;
}>();

/** 保存 / 导入弹窗是否打开：按钮右侧的小箭头跟着展开、收起；
    editing 表示正在摆棋；pure 表示纯净模式（工具栏挪到棋盘下方，只留图标） */
const props = defineProps<{
  saveOpen?: boolean;
  importOpen?: boolean;
  editing?: boolean;
  pure?: boolean;
}>();
const editing = computed(() => !!props.editing);
const pureMode = computed(() => !!props.pure);

const game = useGameStore();
const engine = useEngineStore();
const link = useLinkStore();
const manual = useManualStore();
const toolbarRef = ref<HTMLElement | null>(null);
const saveBtnRef = ref<HTMLButtonElement | null>(null);
const importBtnRef = ref<HTMLButtonElement | null>(null);
const compact = ref(false);
let toolbarObserver: ResizeObserver | null = null;

/** 首选变例：停下分析后仍用最后一批结果，面板与工具栏都不清零 */
const engineLine = computed(() => engine.displayLines.find((l) => l.rank === 1) ?? null);

/** 首选变例的分数：口径与引擎面板一致，统一换算成红方视角 */
const engineScore = computed(() => {
  const line = engineLine.value;
  if (!line) return null;
  const sign = engine.searchRedToMove ? 1 : -1;
  if (line.scoreMate != null) {
    const mate = line.scoreMate * sign;
    return mate >= 0
      ? { text: `红杀 ${mate} 步`, tone: "red" as const }
      : { text: `黑杀 ${-mate} 步`, tone: "black" as const };
  }
  if (line.scoreCp != null) {
    const cp = (line.scoreCp * sign) / 100;
    if (cp > 0) return { text: `+${cp.toFixed(2)}`, tone: "red" as const };
    if (cp < 0) return { text: cp.toFixed(2), tone: "black" as const };
    return { text: "0.00", tone: "even" as const };
  }
  return { text: "—", tone: "even" as const };
});

/** 搜索深度 */
const engineDepth = computed(() => {
  const d = engineLine.value?.depth ?? null;
  return d == null ? null : `深 ${d}`;
});

/** 首选变例展示几个着法：纯净模式没有侧栏，靠这三步看出引擎的主线思路 */
const PURE_ECHO_MOVES = 3;

/** 首选变例的前三步着法（中文记谱，按行棋方逐着交替着色，与引擎面板一致） */
const engineMoves = computed(() => {
  const line = engineLine.value;
  if (!line) return [] as { text: string; red: boolean }[];
  // 引擎给的是中文记谱（黑方为全角数字），显示时统一转成汉字；没有时退回坐标着法
  const source = (line.cn ? toChineseNumerals(line.cn) : line.pv.join("  ")).trim();
  if (!source) return [];
  const redFirst = engine.searchRedToMove;
  return source
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, PURE_ECHO_MOVES)
    .map((text, i) => ({ text, red: redFirst ? i % 2 === 0 : i % 2 === 1 }));
});

/** 悬浮提示：分数 · 深度 · 完整着法串 */
const engineEchoTitle = computed(() => {
  const line = engineLine.value;
  const pv = line ? (line.cn ? toChineseNumerals(line.cn) : line.pv.join(" ")).trim() : "";
  return [engineScore.value?.text, engineDepth.value, pv].filter(Boolean).join("  ");
});

function openSavePanel() {
  const rect = saveBtnRef.value?.getBoundingClientRect();
  emit("open-save", rect ?? undefined);
}

function openImportPanel() {
  const rect = importBtnRef.value?.getBoundingClientRect();
  emit("open-import", rect ?? undefined);
}

// 以「完整文字」状态逐个测量按钮实际宽度：放不下则切换到纯图标模式
function measureToolbar() {
  const el = toolbarRef.value;
  if (!el) return;
  // 纯净模式的工具栏固定是「纯图标 + 靠右 + 窄条」，与剩余宽度无关，
  // 不需要也不应该再按文字宽度去判定紧凑模式。
  if (pureMode.value) {
    compact.value = false;
    return;
  }
  el.classList.add("measuring");
  const style = getComputedStyle(el);
  const gap = Number.parseFloat(style.columnGap) || 0;
  const items = Array.from(el.children) as HTMLElement[];
  const needed = items.reduce(
    (sum, child) => sum + child.getBoundingClientRect().width,
    0
  ) + gap * Math.max(0, items.length - 1);
  const available =
    el.clientWidth -
    (Number.parseFloat(style.paddingLeft) || 0) -
    (Number.parseFloat(style.paddingRight) || 0);
  el.classList.remove("measuring");
  compact.value = needed > available + 1;
}

function scheduleMeasure() {
  requestAnimationFrame(measureToolbar);
}

// 进出纯净模式时布局整体变了（按钮尺寸、换行规则都不同）：重新判定一次紧凑模式
watch(pureMode, scheduleMeasure);

onMounted(() => {
  window.addEventListener("resize", scheduleMeasure);
  if (toolbarRef.value) {
    toolbarObserver = new ResizeObserver(scheduleMeasure);
    toolbarObserver.observe(toolbarRef.value);
  }
  scheduleMeasure();
});
onBeforeUnmount(() => {
  window.removeEventListener("resize", scheduleMeasure);
  toolbarObserver?.disconnect();
});

const canSave = computed(
  () =>
    game.history.length > 0 &&
    // 推演也算回放态：不能把推演着法存成棋谱
    !game.replayMode &&
    !manual.open &&
    !manual.saving &&
    !editing.value
);
// 观战连线时棋盘用于本地推演：执红/执黑、出着、换着都只在本地生效，不会点目标窗口，
// 所以照常可用；只有「自动走子」模式要整组禁用，避免和平台的着法抢着走。
const linkBlocksPlay = computed(() => link.running && link.mode === "auto");
// 摆棋时棋局本身被冻结：执红/执黑、分析、出着、换着、新局一律不可用，
// 避免摆到一半被引擎或新局覆盖。
// 没有引擎时执红/执黑不置灰：点击弹「添加引擎」引导弹窗（need-engine）。
const sideDisabled = computed(
  () => !game.ready || manual.open || linkBlocksPlay.value || editing.value
);
const canPlayNow = computed(
  () =>
    game.ready &&
    !game.gameOver &&
    !game.readOnly &&
    !manual.open &&
    !linkBlocksPlay.value &&
    !editing.value
);

async function stopLink() {
  if (link.running) {
    await link.stop();
  }
}

async function restart() {
  await stopLink();
  manual.close();
  await game.restart();
}

/** 执红 / 执黑：没有引擎时不置灰，点击弹「添加引擎」引导弹窗 */
function toggleSide(side: "red" | "black") {
  if (!engine.selected) {
    emit("need-engine");
    return;
  }
  void game.toggleEngineSide(side);
}

async function toggleAnalyze() {
  if (engine.analyzing) {
    await engine.stop();
    return;
  }
  // 没有引擎时点分析：弹「添加引擎」引导弹窗，而不是只在面板里报错
  if (!engine.selected) {
    emit("need-engine");
    return;
  }
  await engine.start(game.fen, game.history, {
    ply: game.history.length,
    redToMove: game.redGo
  });
}

// 连线中只有辅助走子允许手动开/停分析：观战的分析由连线托管（一直跟着盘面），
// 自动走子引擎在执子，都不让人插手；辅助走子默认关分析，想看引擎意见就点这里。
const analyzeBlockedByLink = computed(
  () => link.running && link.mode !== "assist"
);
const analyzeTitle = computed(() =>
  link.running && link.mode === "assist"
    ? "开 / 停引擎分析（走子评分不受影响）"
    : "局面分析"
);

async function playNow() {
  if (!canPlayNow.value) return;
  // 没有引擎时点出着：弹「添加引擎」引导弹窗
  if (!engine.selected) {
    emit("need-engine");
    return;
  }
  // 启动引擎只走一步；思考中再次点击则立即取当前最佳着法
  await game.playOneMove();
}

/** 换着：引擎思考中可换候选；引擎刚走完一步可收回重走 */
const canSwap = computed(() => {
  if (
    !game.ready ||
    game.gameOver ||
    game.readOnly ||
    manual.open ||
    linkBlocksPlay.value ||
    editing.value ||
    !engine.selected
  ) {
    return false;
  }
  const last = game.lastEngineMove;
  const lastMatches =
    !!last &&
    game.history.length > 0 &&
    game.history[game.history.length - 1] === last;
  const pendingOneShot = game.oneShotSide === game.turn;
  return engine.awaitingMove || (lastMatches && !pendingOneShot);
});

function swapMove() {
  if (!canSwap.value) return;
  void game.swapMove();
}
</script>

<template>
  <div
    ref="toolbarRef"
    class="tool-buttons-container tool-buttons-container--labels"
    :class="{ compact, pure: pureMode }"
  >
    <!-- 纯净模式：左侧只显示引擎分数、深度和首选变例的前三步；停下分析后保留最后结果 -->
    <span
      v-if="pureMode && (engineScore || engineDepth || engineMoves.length)"
      class="tool-engine-echo"
      :title="engineEchoTitle || undefined"
    >
      <span
        v-if="engineScore"
        class="echo-score"
        :class="engineScore.tone"
      >{{ engineScore.text }}</span>
      <span
        v-if="engineDepth"
        class="echo-depth"
      >{{ engineDepth }}</span>
      <span
        v-for="(mv, i) in engineMoves"
        :key="i"
        class="echo-move"
        :class="{ red: mv.red }"
      >{{ mv.text }}</span>
    </span>

    <button
      class="tool-btn-outer"
      type="button"
      title="新建棋谱"
      :disabled="editing"
      @click="restart"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4.5 3h10l5 5v13H4.5z" />
        <path d="M14.5 3v5h5" />
        <path d="M12 11v7M8.75 14.5h6.5" />
      </svg>
      <span class="tool-btn-label">新局</span>
    </button>

    <span class="tool-btn-divider" aria-hidden="true">|</span>

    <button
      class="tool-btn-outer tool-btn-red"
      type="button"
      :title="engine.selected ? '引擎执红' : '引擎执红（尚未添加引擎，点击添加）'"
      :class="{ active: game.engineRed }"
      :disabled="sideDisabled"
      @click="toggleSide('red')"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="5" width="16" height="11" rx="1.5" />
        <path d="M12 16v3M8 19h8" />
      </svg>
      <span class="tool-btn-label">执红</span>
    </button>

    <button
      class="tool-btn-outer"
      type="button"
      :title="engine.selected ? '引擎执黑' : '引擎执黑（尚未添加引擎，点击添加）'"
      :class="{ active: game.engineBlack }"
      :disabled="sideDisabled"
      @click="toggleSide('black')"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="5" width="16" height="11" rx="1.5" />
        <path d="M12 16v3M8 19h8" />
      </svg>
      <span class="tool-btn-label">执黑</span>
    </button>

    <span class="tool-btn-divider" aria-hidden="true">|</span>

    <button
      class="tool-btn-outer"
      type="button"
      :title="analyzeTitle"
      :class="{ active: engine.analyzing }"
      :disabled="!game.ready || game.autoPlaying || analyzeBlockedByLink || editing"
      @click="toggleAnalyze"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="10.5" cy="10.5" r="5.5" />
        <path d="M14.5 14.5 20 20" />
      </svg>
      <span class="tool-btn-label">分析</span>
    </button>

    <button
      class="tool-btn-outer"
      type="button"
      title="立即出着（未开启引擎时自动让当前行棋方由引擎执子）"
      :disabled="!canPlayNow"
      @click="playNow"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M13 2 5 13h6l-1 9 9-12h-6z" />
      </svg>
      <span class="tool-btn-label">出着</span>
    </button>

    <button
      class="tool-btn-outer"
      type="button"
      title="换着（思考中排掉当前候选着法；刚走完则收回这一步换一着）"
      :disabled="!canSwap"
      @click="swapMove"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="8.6" />
        <path d="M5.9 5.9 18.1 18.1" />
      </svg>
      <span class="tool-btn-label">换着</span>
    </button>

    <button
      class="tool-btn-outer"
      type="button"
      title="翻转棋盘"
      :disabled="!game.ready"
      @click="game.toggleFlip()"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4.2 19.4h6.2V4.6z" />
        <path d="M13.6 4.6v14.8h6.2z" />
      </svg>
      <span class="tool-btn-label">翻转</span>
    </button>

    <span class="tool-btn-divider" aria-hidden="true">|</span>

    <button
      ref="importBtnRef"
      class="tool-btn-outer"
      type="button"
      title="导入棋谱"
      @click="openImportPanel"
    >
      <svg class="tool-btn-icon tool-btn-icon--import" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="5" y="4" width="14" height="16" rx="1.5" />
        <path d="M9 4V3.2a3 3 0 0 1 6 0V4" />
        <rect x="8" y="4" width="8" height="3.5" rx="0.6" />
        <path d="M8.5 12h7M8.5 16h7" />
      </svg>
      <span class="tool-btn-label">导入</span>
      <svg
        class="tool-btn-caret"
        :class="{ open: importOpen }"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path d="M6.5 9.5 12 15 17.5 9.5" />
      </svg>
    </button>

    <div class="tool-save-group" @click.stop>
      <button
        ref="saveBtnRef"
        class="tool-btn-outer"
        type="button"
        title="保存 / 分享"
        :disabled="!canSave"
        @click="openSavePanel"
      >
        <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 3h11l3 3v15H5z" />
          <path d="M8 3v5h7V3" />
          <rect x="8" y="14" width="8" height="6" />
        </svg>
        <span class="tool-btn-label">保存 / 分享</span>
        <svg
          class="tool-btn-caret"
          :class="{ open: saveOpen }"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path d="M6.5 9.5 12 15 17.5 9.5" />
        </svg>
      </button>
    </div>

    <button
      class="tool-btn-outer"
      type="button"
      :class="{ active: editing }"
      :title="editing ? '退出摆棋，把摆好的局面载入棋局' : '编辑局面（摆棋后载入棋局）'"
      @click="emit('toggle-edit')"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5.5 14 15 4.5l3 3L8.5 17.5l-3.8.8.8-3.8z" />
        <path d="M13 5.5 16 8.5" />
        <path d="M4 20h16" />
      </svg>
      <span class="tool-btn-label">{{ editing ? "完成" : "编辑" }}</span>
    </button>

  </div>
</template>

<style scoped>
.tool-buttons-container {
  width: 100%;
  /* 作为纵向 flex 项目，默认 min-width: auto 会被按钮撑成单行宽度，
     导致换行后第二行以被撑宽的容器为基准居中、跑出工具栏边框。
     这里允许收缩到父容器实际宽度，换行严格限制在工具栏内部。 */
  min-width: 0;
  max-width: 100%;
  min-height: 42px;
  display: flex;
  /* 窗口拖窄时按钮按行折返，避免工具栏把窗口撑住、出现横向裁切 */
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  column-gap: 7px;
  row-gap: 3px;
  padding: 3px 7px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
}

.tool-btn-outer {
  position: relative;
  display: inline-flex;
  flex: none;
  /* 允许在极窄空间内收缩，内容不向外溢出 */
  min-width: 0;
  max-width: 100%;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 6px;
  white-space: nowrap;
  overflow: hidden;
  border: 1px solid transparent;
  border-radius: 6px;
  background: none;
  color: var(--fg);
  font: inherit;
  cursor: pointer;
  transition: color 0.16s ease, background 0.16s ease, border-color 0.16s ease,
    box-shadow 0.16s ease, transform 0.16s ease;
}

.tool-btn-outer:not(:disabled):hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}

.tool-btn-outer:not(:disabled):active {
  transform: translateY(1px);
}

.tool-btn-outer:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.tool-btn-outer:disabled {
  opacity: 0.4;
  cursor: default;
}

.tool-btn-outer.tool-btn-red,
.tool-btn-outer.tool-btn-red:hover,
.tool-btn-outer.tool-btn-red:disabled {
  color: var(--danger);
}

/* 选中态：柔光渐变 + 内高光 + 底部指示线，按语义区分颜色 */
.tool-btn-outer.active {
  --state-rgb: var(--state-blue-rgb);
  --state-fg: var(--state-blue-fg);
}

.tool-btn-outer.tool-btn-red.active {
  --state-rgb: var(--state-red-rgb);
  --state-fg: var(--state-red-fg);
}

.tool-btn-outer.active:not(:disabled) {
  border-color: rgba(var(--state-rgb), 0.5);
  background: linear-gradient(
    180deg,
    rgba(var(--state-rgb), 0.22),
    rgba(var(--state-rgb), 0.07)
  );
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.08),
    inset 0 -1px 0 rgba(var(--state-rgb), 0.3),
    0 3px 10px rgba(var(--state-rgb), 0.12);
  color: var(--state-fg);
}

.tool-btn-outer.active:not(:disabled):hover {
  background: linear-gradient(
    180deg,
    rgba(var(--state-rgb), 0.3),
    rgba(var(--state-rgb), 0.12)
  );
}

.tool-btn-outer.active:not(:disabled)::after {
  content: "";
  position: absolute;
  bottom: 3px;
  left: 50%;
  width: 12px;
  height: 2px;
  border-radius: 2px;
  background: var(--state-fg);
  box-shadow: 0 0 6px rgba(var(--state-rgb), 0.6);
  transform: translateX(-50%);
}

.tool-btn-divider {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 30px;
  color: var(--scrollbar-thumb);
  font-size: 13px;
  user-select: none;
}

.tool-btn-icon {
  width: 17px;
  height: 17px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.tool-btn-icon--import {
  width: 19px;
  height: 19px;
  stroke-width: 1.85;
}

.tool-btn-label {
  font-size: 13px;
  color: var(--fg-dim);
  white-space: nowrap;
}

/* 保存 / 导入 右侧的下拉箭头：弹窗打开时翻转朝上 */
.tool-btn-caret {
  width: 11px;
  height: 11px;
  flex: none;
  margin-left: -1px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.65;
  transition: transform 0.18s ease, opacity 0.16s ease;
}

.tool-btn-caret.open {
  transform: rotate(180deg);
  opacity: 1;
}

.tool-btn-outer:hover .tool-btn-caret,
.tool-btn-outer:focus-visible .tool-btn-caret {
  opacity: 1;
}

.tool-buttons-container.compact .tool-btn-caret {
  display: none;
}

.tool-btn-outer:hover .tool-btn-label {
  color: var(--fg);
}

.tool-btn-outer.tool-btn-red .tool-btn-label,
.tool-btn-outer.tool-btn-red:hover .tool-btn-label {
  color: var(--danger);
}

.tool-btn-outer.active:not(:disabled) .tool-btn-label {
  color: var(--state-fg);
}

.tool-save-group {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
}

/* 宽度不足：只保留图标，仍用 title 显示名称 */
.tool-buttons-container.compact .tool-btn-outer {
  width: 32px;
  min-width: 32px;
  padding: 0;
  gap: 0;
}

.tool-buttons-container.compact .tool-btn-label {
  display: none;
}

.tool-buttons-container.compact .tool-btn-divider {
  width: 9px;
}

/* 测量时临时按完整文字布局，判断是否需要切换紧凑模式 */
.tool-buttons-container.measuring .tool-btn-outer {
  width: auto !important;
  min-width: 0 !important;
  padding: 0 6px !important;
  gap: 6px !important;
}

.tool-buttons-container.measuring .tool-btn-label {
  display: inline !important;
}

.tool-buttons-container.measuring .tool-btn-divider {
  width: 12px !important;
}

/* —— 纯净模式 ——
   工具栏不再停在窗口顶部，而是挪到棋盘下方的一条窄横条：
   只留图标、整体靠右、尺寸比常规工具栏小一圈；
   上边直接贴住棋盘，左边直接贴住左侧导航栏，中间不留任何空隙。 */
.tool-buttons-container.pure {
  /* .game-main 是纵向 flex：排到棋盘正文之后，就落在棋盘下边 */
  order: 1;
  /* 高度只由内容（28px 按钮 + 上下 2px 内边距）决定，不被上下挤压 */
  flex: 0 0 auto;
  min-height: 0;
  /* 图标靠右对齐 */
  justify-content: flex-end;
  /* 左侧多了引擎输出，窄窗口下只压窄它，不让图标折到第二行 */
  flex-wrap: nowrap;
  column-gap: 2px;
  row-gap: 2px;
  padding: 2px 6px;
  /* 上边接棋盘、左边接导航栏、右边和下边接窗口边缘：四角不再收圆 */
  border-left: 0;
  border-radius: 0;
}

/* 按钮 32px→28px、图标 17px→19px：图标更清楚，整条仍比常规工具栏（42px 起）矮一截 */
.tool-buttons-container.pure .tool-btn-outer {
  width: 30px;
  min-width: 30px;
  height: 28px;
  padding: 0;
  gap: 0;
}

/* 纯净模式只显示图标：文字与下拉箭头一律收起，说明靠 title 悬浮提示 */
.tool-buttons-container.pure .tool-btn-label,
.tool-buttons-container.pure .tool-btn-caret {
  display: none;
}

.tool-buttons-container.pure .tool-btn-icon {
  width: 19px;
  height: 19px;
}

.tool-buttons-container.pure .tool-btn-icon--import {
  width: 20px;
  height: 20px;
}

/* 分隔符换成 1px 细线：图标行里「|」字符太抢眼，也占宽度 */
.tool-buttons-container.pure .tool-btn-divider {
  width: 1px;
  min-width: 1px;
  height: 16px;
  font-size: 0;
  color: transparent;
  background: var(--divider);
}

/* 选中态底部那条指示线跟着按钮缩小 */
.tool-buttons-container.pure .tool-btn-outer.active:not(:disabled)::after {
  bottom: 2px;
  width: 12px;
  height: 1.5px;
}

.tool-buttons-container.pure .tool-engine-echo {
  flex: 0 1 auto;
  min-width: 0;
  /* 最多占工具栏一半，超出部分省略 */
  max-width: 50%;
  /* 把右侧图标组继续顶到最右，本行贴住工具栏左缘 */
  margin-right: auto;
  padding-left: 2px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 12px;
  line-height: 1;
  color: var(--fg-dim);
  font-variant-numeric: tabular-nums;
  user-select: text;
}

/* 最前面的分数：红方占优用红、黑方占优用亮音、均势用灰，与引擎面板同色 */
.tool-buttons-container.pure .echo-score {
  margin-right: 9px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.tool-buttons-container.pure .echo-score.red {
  color: var(--side-red);
}

.tool-buttons-container.pure .echo-score.black {
  color: var(--fg);
}

.tool-buttons-container.pure .echo-score.even {
  color: var(--fg-dim);
}

/* 深度：比分数弱一档的辅助信息 */
.tool-buttons-container.pure .echo-depth {
  margin-right: 9px;
  opacity: 0.8;
  font-variant-numeric: tabular-nums;
}

.tool-buttons-container.pure .echo-move {
  margin-right: 7px;
  font-weight: 600;
}

.tool-buttons-container.pure .echo-move:last-child {
  margin-right: 0;
}

/* 和引擎面板一致：红方走子用红方色，黑方保持中性灰 */
.tool-buttons-container.pure .echo-move.red {
  color: var(--side-red);
}
</style>
