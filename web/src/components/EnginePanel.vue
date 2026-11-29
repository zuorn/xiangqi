<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { open } from "@tauri-apps/plugin-dialog";
import { useEngineStore, type EngineLine } from "../stores/engine";
import { useGameStore } from "../stores/game";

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

function scoreText(line: EngineLine): string {
  if (line.scoreMate != null) return `杀 ${line.scoreMate}`;
  if (line.scoreCp != null) return (line.scoreCp / 100).toFixed(2);
  return "—";
}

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
      <article v-for="line in engine.lines" :key="line.rank" class="line" :class="{ first: line.rank === 1 }">
        <div class="line-head">
          <span class="rank">{{ line.rank }}</span>
          <span class="score">{{ scoreText(line) }}</span>
          <span class="meta">
            深 {{ line.depth ?? "—" }} · {{ npsText(line.nps) }}nps · {{ timeText(line.timeMs) }}
          </span>
        </div>
        <div class="pv">{{ line.cn || line.pv.join(" ") || "—" }}</div>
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
  flex: 1 0 auto;
  min-height: 220px;
  padding: 12px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid #3a3d43;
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
  background: rgba(0, 0, 0, 0.55);
}

.modal-card {
  width: 320px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border-radius: 10px;
  background: var(--bg-panel);
  border: 1px solid #3a3d43;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.5);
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
  border: 1px solid #3a3d43;
  background: #232427;
  color: var(--fg);
  font-size: 13px;
}

.mini {
  padding: 4px 10px;
  border: 1px solid #3a3d43;
  border-radius: 6px;
  background: #232427;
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
  border: 1px solid #3a3d43;
  background: #232427;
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
  border: 1px solid #3a3d43;
  background: #232427;
  color: var(--fg);
  font-size: 12px;
}

.panel-error {
  margin: 0;
  font-size: 12px;
  color: #e0a33a;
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
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
  transition: scrollbar-color 0.15s;
}

.lines:hover,
.lines.scrolling {
  scrollbar-color: #5a5d63 transparent;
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
  background: #5a5d63;
}

.line {
  padding: 6px 8px;
  border-radius: 6px;
  background: #232427;
  border-left: 3px solid #3a3d43;
}

.line.first {
  border-left-color: #800080;
}

.line-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.rank {
  font-size: 12px;
  font-weight: 700;
  color: var(--fg-dim);
}

.score {
  font-size: 14px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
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
</style>
