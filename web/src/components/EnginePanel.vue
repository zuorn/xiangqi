<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { open } from "@tauri-apps/plugin-dialog";
import { useEngineStore, type EngineLine } from "../stores/engine";
import { useGameStore } from "../stores/game";
import { toChineseNumerals } from "../utils/notation";

const engine = useEngineStore();
const game = useGameStore();
const busy = ref(false);
const showSettings = ref(false);
const linesScrolling = ref(false);
let linesScrollTimer: number | null = null;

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

const engineOptions = computed(() => engine.engines);

const thinkUnit = computed(() => {
  switch (engine.playModel) {
    case "time":
      return "ms";
    case "depth":
      return "层";
    case "nodes":
      return "节点";
    default:
      return "";
  }
});

onMounted(() => {
  void engine.init();
});

async function addEngine() {
  try {
    const path = await open({
      multiple: false,
      directory: false,
      title: "选择引擎程序",
      filters: [{ name: "可执行文件", extensions: ["exe"] }]
    });
    if (typeof path === "string" && path) {
      busy.value = true;
      await engine.add(path);
      busy.value = false;
    }
  } catch (e) {
    engine.error = String(e);
  }
}

async function onSelect(e: Event) {
  const name = (e.target as HTMLSelectElement).value;
  if (!name) return;
  const wasAnalyzing = engine.analyzing && !game.autoPlaying;
  await engine.select(name);
  if (wasAnalyzing) {
    await engine.start(game.fen, game.history, {
      ply: game.history.length,
      redToMove: game.redGo
    });
  }
  if (game.autoPlaying) game.maybeTriggerEngineMove();
}

async function onMultipv(e: Event) {
  const n = Number((e.target as HTMLSelectElement).value);
  const wasAnalyzing = engine.analyzing && !game.autoPlaying;
  await engine.setMultipv(n);
  if (wasAnalyzing) {
    await engine.start(game.fen, game.history, {
      ply: game.history.length,
      redToMove: game.redGo
    });
  }
  if (game.autoPlaying) game.maybeTriggerEngineMove();
}

async function removeEngine() {
  if (!engine.selected) return;
  await engine.removeSelected();
  if (!engine.selected) {
    await game.stopAutoPlay();
  } else if (game.autoPlaying) {
    game.maybeTriggerEngineMove();
  }
}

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
  engine.lines.map((line) => ({ line, score: scoreView(line) }))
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
        class="mini gear"
        type="button"
        title="引擎设置"
        @click="showSettings = true"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
          <circle cx="16" cy="7" r="2" />
          <circle cx="10" cy="17" r="2" />
        </svg>
      </button>
    </header>

    <p v-if="engine.error" class="panel-error">{{ engine.error }}</p>

    <div v-if="showSettings" class="modal-mask" @click.self="showSettings = false">
      <div class="modal-card">
        <header class="modal-head">
          <h3 class="modal-title">引擎设置</h3>
          <button class="mini" type="button" @click="showSettings = false">关闭</button>
        </header>
        <div class="engine-row">
          <select class="engine-select" :value="engine.selected ?? ''" @change="onSelect">
            <option value="" disabled>选择引擎</option>
            <option v-for="cfg in engineOptions" :key="cfg.name" :value="cfg.name">
              {{ cfg.name }}
            </option>
          </select>
        </div>
        <div class="engine-row">
          <button class="mini" type="button" :disabled="busy" @click="addEngine">
            添加引擎
          </button>
          <button
            class="mini"
            type="button"
            :disabled="!engine.selected || busy"
            @click="removeEngine"
          >
            删除引擎
          </button>
        </div>
        <p v-if="busy" class="panel-hint">正在探测引擎…</p>
        <div class="engine-row think-row">
          <label class="think">
            思考
            <select v-model="engine.playModel">
              <option value="time">固定时间</option>
              <option value="depth">固定深度</option>
              <option value="nodes">固定节点</option>
              <option value="infinite">无限思考</option>
            </select>
          </label>
          <label class="think-value">
            <input
              v-model.number="engine.playValue"
              type="number"
              min="1"
              :disabled="engine.playModel === 'infinite'"
            />
            <span>{{ thinkUnit }}</span>
          </label>
        </div>
        <div v-if="engine.selectedConfig?.options.MultiPV !== undefined" class="engine-row">
          <label class="multipv">
            路数
            <select :value="String(engine.multipv)" @change="onMultipv">
              <option v-for="n in 5" :key="n" :value="String(n)">{{ n }}</option>
            </select>
          </label>
        </div>
      </div>
    </div>

    <div class="lines" :class="{ scrolling: linesScrolling }" @scroll="onLinesScroll">
      <article
        v-for="row in lineRows"
        :key="row.line.rank"
        class="line"
        :class="{ first: row.line.rank === 1 }"
      >
        <div class="line-head">
          <span class="rank">{{ row.line.rank }}</span>
          <span class="score" :class="row.score.side">
            <span v-if="row.score.label" class="score-label">{{ row.score.label }}</span>
            <span class="score-value">{{ row.score.value }}</span>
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
      <p v-if="!engine.lines.length" class="panel-hint">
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
  padding: 12px;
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
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px 6px;
}

.gear svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--overlay);
}

.modal-card {
  width: 320px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border-radius: 10px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  box-shadow: var(--modal-shadow);
}

.modal-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.modal-head .mini {
  margin-left: auto;
}

.modal-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 1px;
}

.panel-title {
  margin: 0;
  /* 与棋谱面板标题保持一致 */
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 1px;
}

.engine-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.think-row {
  flex-wrap: wrap;
}

.engine-select {
  flex: 1;
  min-width: 0;
  padding: 5px 6px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--fg);
  font-size: 13px;
}

.mini {
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-elevated);
  color: var(--fg);
  font-size: 12px;
  cursor: pointer;
}

.mini:disabled {
  opacity: 0.45;
  cursor: default;
}

.think {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--fg-dim);
}

.think select,
.think-value input {
  padding: 3px 4px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--fg);
  font-size: 12px;
}

.think-value {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  font-size: 12px;
  color: var(--fg-dim);
}

.think-value input {
  width: 80px;
}

.think-value input:disabled {
  opacity: 0.45;
}

.multipv {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--fg-dim);
}

.multipv select {
  padding: 3px 4px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--fg);
  font-size: 12px;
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
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.5px;
}

.score-value {
  font-size: 13px;
}

.meta {
  margin-left: auto;
  font-size: 11px;
  color: var(--fg-dim);
  font-variant-numeric: tabular-nums;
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
