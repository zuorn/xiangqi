<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useEngineStore, type EngineLine } from "../stores/engine";
import { useGameStore } from "../stores/game";
import { toChineseNumerals } from "../utils/notation";
import EngineQuickSettings from "./EngineQuickSettings.vue";

const engine = useEngineStore();
const game = useGameStore();
const showSettings = ref(false);
const gearBtn = ref<HTMLElement | null>(null);
const popPos = ref({ top: 60, left: 952 });
const linesScrolling = ref(false);
let linesScrollTimer: number | null = null;

const emit = defineEmits<{
  (e: "open-settings"): void;
}>();

/** 弹出面板挂在齿轮按钮下方、右边缘对齐按钮 */
function toggleSettings() {
  if (showSettings.value) {
    showSettings.value = false;
    return;
  }
  const rect = gearBtn.value?.getBoundingClientRect();
  if (!rect) return;
  const width = 300;
  const left = Math.min(
    Math.max(8, rect.right - width),
    window.innerWidth - width - 8
  );
  popPos.value = { top: rect.bottom + 6, left };
  showSettings.value = true;
}

function onOpenSettings() {
  showSettings.value = false;
  emit("open-settings");
}

function closeSettings() {
  showSettings.value = false;
}

function onLinesScroll() {
  linesScrolling.value = true;
  if (linesScrollTimer != null) window.clearTimeout(linesScrollTimer);
  linesScrollTimer = window.setTimeout(() => {
    linesScrolling.value = false;
    linesScrollTimer = null;
  }, 800);
}

onBeforeUnmount(() => {
  if (linesScrollTimer != null) window.clearTimeout(linesScrollTimer);
});

onMounted(() => {
  void engine.init();
});

type ScoreSide = "red" | "black" | "even";

interface ScoreView {
  side: ScoreSide;
  /** 分数归属说明，如“红分”“红杀” */
  label: string;
  /** 分数或杀棋步数 */
  value: string;
}

/**
 * 引擎分数按行棋方计算，这里统一换算成红方视角：红方占优为正、黑方占优为负。
 * 分数以“红分”标注口径，颜色则按谁占优来定：红方占优用红胶囊、黑方占优用黑胶囊，
 * 避免只看到一个没有含义的数字。
 */
function scoreView(line: EngineLine): ScoreView {
  const sign = engine.searchRedToMove ? 1 : -1;
  if (line.scoreMate != null) {
    const mate = line.scoreMate * sign;
    return mate >= 0
      ? { side: "red", label: "红杀", value: `${mate} 步` }
      : { side: "black", label: "黑杀", value: `${-mate} 步` };
  }
  if (line.scoreCp != null) {
    const cp = (line.scoreCp * sign) / 100;
    if (cp > 0) return { side: "red", label: "红分", value: `+${cp.toFixed(2)}` };
    if (cp < 0) return { side: "black", label: "红分", value: cp.toFixed(2) };
    return { side: "even", label: "均势", value: "0.00" };
  }
  return { side: "even", label: "", value: "—" };
}

const lineRows = computed(() =>
  engine.displayLines.map((line) => ({ line, score: scoreView(line) }))
);

function npsText(nps: number | null): string {
  if (!nps) return "—";
  if (nps >= 1_000_000) return `${(nps / 1_000_000).toFixed(1)}M`;
  if (nps >= 1_000) return `${(nps / 1_000).toFixed(0)}k`;
  return String(nps);
}

function timeText(ms: number | null): string {
  if (ms == null) return "—";
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

/** 把引擎着法拆成单步，并按行棋方标出红方走子；首着由行棋方执子，之后逐着交替。 */
function pvSegments(line: EngineLine): { text: string; red: boolean }[] {
  // cn 是中文记谱（黑方为全角数字），显示时统一转成汉字；没有 cn 时才退回引擎坐标。
  const source = (line.cn ? toChineseNumerals(line.cn) : line.pv.join("  ")).trim();
  if (!source) return [{ text: "—", red: false }];
  const redFirst = engine.searchRedToMove;
  return source
    .split(/\s+/)
    .filter(Boolean)
    .map((text, i) => ({ text, red: redFirst ? i % 2 === 0 : i % 2 === 1 }));
}
</script>

<template>
  <section class="engine-panel">
    <header class="panel-head">
      <h2 class="panel-title">引擎</h2>
      <button
        ref="gearBtn"
        class="gear"
        type="button"
        title="引擎设置"
        aria-label="引擎设置"
        :class="{ active: showSettings }"
        @pointerdown.stop
        @click="toggleSettings"
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M8 0a8.2 8.2 0 0 1 .701.031C9.444.095 9.99.645 10.16 1.29l.288 1.107c.018.066.079.158.212.224.231.114.454.243.668.386.123.082.233.09.299.071l1.103-.303c.644-.176 1.392.021 1.82.63.27.385.506.792.704 1.218.315.675.111 1.422-.364 1.891l-.814.806c-.049.048-.098.147-.088.294.016.257.016.515 0 .772-.01.147.038.246.088.294l.814.806c.475.469.679 1.216.364 1.891a7.977 7.977 0 0 1-.704 1.217c-.428.61-1.176.807-1.82.63l-1.102-.302c-.067-.019-.177-.011-.3.071a5.909 5.909 0 0 1-.668.386c-.133.066-.194.158-.211.224l-.29 1.106c-.168.646-.715 1.196-1.458 1.26a8.006 8.006 0 0 1-1.402 0c-.743-.064-1.289-.614-1.458-1.26l-.289-1.106c-.018-.066-.079-.158-.212-.224a5.738 5.738 0 0 1-.668-.386c-.123-.082-.233-.09-.299-.071l-1.103.303c-.644.176-1.392-.021-1.82-.63a8.12 8.12 0 0 1-.704-1.218c-.315-.675-.111-1.422.363-1.891l.815-.806c.05-.048.098-.147.088-.294a6.214 6.214 0 0 1 0-.772c.01-.147-.038-.246-.088-.294l-.815-.806C.635 6.045.431 5.298.746 4.623a7.92 7.92 0 0 1 .704-1.217c.428-.61 1.176-.807 1.82-.63l1.102.302c.067.019.177.011.3-.071.214-.143.437-.272.668-.386.133-.066.194-.158.211-.224l.29-1.106C6.009.645 6.556.095 7.299.03 7.53.01 7.764 0 8 0Zm-.571 1.525c-.036.003-.108.036-.137.146l-.289 1.105c-.147.561-.549.967-.998 1.189-.173.086-.34.183-.5.29-.417.278-.97.423-1.529.27l-1.103-.303c-.109-.03-.175.016-.195.045-.22.312-.412.644-.573.99-.014.031-.021.11.059.19l.815.806c.411.406.562.957.53 1.456a4.709 4.709 0 0 0 0 .582c.032.499-.119 1.05-.53 1.456l-.815.806c-.081.08-.073.159-.059.19.162.346.353.677.573.989.02.03.085.076.195.046l1.102-.303c.56-.153 1.113-.008 1.53.27.161.107.328.204.501.29.447.222.85.629.997 1.189l.289 1.105c.029.109.101.143.137.146a6.6 6.6 0 0 0 1.142 0c.036-.003.108-.036.137-.146l.289-1.105c.147-.561.549-.967.998-1.189.173-.086.34-.183.5-.29.417-.278.97-.423 1.529-.27l1.103.303c.109.029.175-.016.195-.045.22-.313.411-.644.573-.99.014-.031.021-.11-.059-.19l-.815-.806c-.411-.406-.562-.957-.53-1.456a4.709 4.709 0 0 0 0-.582c-.032-.499.119-1.05.53-1.456l.815-.806c.081-.08.073-.159.059-.19a6.464 6.464 0 0 0-.573-.989c-.02-.03-.085-.076-.195-.046l-1.102.303c-.56.153-1.113.008-1.53-.27a4.44 4.44 0 0 0-.501-.29c-.447-.222-.85-.629-.997-1.189l-.289-1.105c-.029-.11-.101-.143-.137-.146a6.6 6.6 0 0 0-1.142 0ZM11 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM9.5 8a1.5 1.5 0 1 0-3.001.001A1.5 1.5 0 0 0 9.5 8Z"
          />
        </svg>
      </button>
    </header>

    <p v-if="engine.error" class="panel-error">{{ engine.error }}</p>

    <EngineQuickSettings
      v-if="showSettings"
      :top="popPos.top"
      :left="popPos.left"
      @close="closeSettings"
      @open-settings="onOpenSettings"
    />

    <div class="lines" :class="{ scrolling: linesScrolling }" @scroll="onLinesScroll">
      <article
        v-for="row in lineRows"
        :key="row.line.rank"
        class="line"
        :class="{ first: row.line.rank === 1 }"
      >
        <div class="line-head">
          <span class="head-main">
            <span class="rank">{{ row.line.rank }}</span>
            <span class="score" :class="row.score.side">
              <span v-if="row.score.label" class="score-label">{{ row.score.label }}</span>
              <span class="score-value">{{ row.score.value }}</span>
            </span>
          </span>
          <span class="meta">
            深 {{ row.line.depth ?? "—" }} · {{ npsText(row.line.nps) }}nps · {{ timeText(row.line.timeMs) }}
          </span>
        </div>
        <div class="pv">
          <span
            v-for="(seg, i) in pvSegments(row.line)"
            :key="i"
            class="pv-move"
            :class="{ red: seg.red }"
          >{{ seg.text }}</span>
        </div>
      </article>
      <p v-if="!engine.displayLines.length" class="panel-hint">
        {{
          engine.selected
            ? "在顶部工具栏开始分析或让引擎执子"
            : engine.engines.length
              ? "请在引擎设置中选择引擎"
              : "尚未添加引擎，请在引擎设置中添加"
        }}
      </p>
    </div>
  </section>
</template>

<style scoped>
.engine-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  flex: 1 1 auto;
  min-height: 120px;
  max-height: 100%;
  /* 与棋谱面板一致：上下 10px、左右 12px，标题的落位才对得上 */
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
}

.panel-head {
  display: flex;
  align-items: center;
}

.gear {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  /* 收小到 20px：这一行的高度就由标题行决定，标题不会被齿轮按钮顶下去 */
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fg-dim);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}

.gear:hover,
.gear.active {
  background: var(--bg-hover);
  color: var(--fg);
}

.gear:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--focus-ring);
}

.gear svg {
  width: 15px;
  height: 15px;
  fill: currentColor;
  stroke: none;
}

.panel-title {
  margin: 0;
  /* 与棋谱面板标题保持一致 */
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 1px;
}

.panel-error {
  margin: 0;
  font-size: 12px;
  color: var(--warn);
}

.panel-hint {
  margin: 0;
  font-size: 12px;
  color: var(--fg-dim);
}

.lines {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-right: 2px;
  /* 滚动条轨道始终占位，避免出现/消失时列表宽度反复横跳；
     滑块平时隐藏，hover 或滚动时再显示。 */
  scrollbar-gutter: stable;
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
  transition: scrollbar-color 0.15s;
}

.lines:hover,
.lines.scrolling {
  scrollbar-color: var(--scrollbar-thumb) transparent;
}

.lines::-webkit-scrollbar {
  width: 6px;
  background: transparent;
}

.lines::-webkit-scrollbar-track {
  background: transparent;
}

.lines::-webkit-scrollbar-thumb {
  border-radius: 3px;
  background: transparent;
}

.lines:hover::-webkit-scrollbar-thumb,
.lines.scrolling::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb);
}

.line {
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--bg-elevated);
  border-left: 3px solid var(--border);
}

.line.first {
  border-left-color: var(--purple);
}

.line-head {
  display: flex;
  align-items: center;
  /* 面板变窄时让「深度 / 速度 / 用时」整块折到下一行，不在数值中间断行 */
  flex-wrap: wrap;
  /* 同一行时把 meta 顶到右侧；meta 被折到第二行时自然从左边开始 */
  justify-content: space-between;
  gap: 8px;
  row-gap: 2px;
}

.head-main {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.rank {
  font-size: 12px;
  font-weight: 700;
  color: var(--fg-dim);
}

/* 分数用胶囊标签呈现：底色随阵营，字色同阵营，标签写明“红分/黑杀”等含义 */
.score {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  padding: 1px 9px;
  border-radius: 999px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
}

.score.red {
  color: var(--side-red);
  background: var(--score-red-bg);
}

.score.black {
  color: var(--side-black);
  background: var(--score-black-bg);
}

.score.even {
  color: var(--fg-dim);
  background: var(--score-even-bg);
}

.score-label {
  /* 与右侧的分数数值同号，避免胶囊里两段文字一大一小 */
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.5px;
}

.score-value {
  font-size: 13px;
}

.meta {
  font-size: 11px;
  color: var(--fg-dim);
  font-variant-numeric: tabular-nums;
  /* 深度、速度、用时视为一整块：宽度不够时整体下移一行，不拆开 */
  white-space: nowrap;
}

.pv {
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--fg);
  word-break: break-all;
  user-select: text;
}

.pv-move {
  margin-right: 0.6em;
}

.pv-move:last-child {
  margin-right: 0;
}

.pv-move.red {
  color: var(--side-red);
}
</style>








