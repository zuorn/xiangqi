<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { open } from "@tauri-apps/plugin-dialog";
import { useEngineStore, type EngineLine } from "../stores/engine";
import { useGameStore } from "../stores/game";

const engine = useEngineStore();
const game = useGameStore();
const busy = ref(false);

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

async function toggleAnalyze() {
  if (engine.analyzing) {
    await engine.stop();
    return;
  }
  await engine.start(game.fen, game.history, {
    ply: game.history.length,
    redToMove: game.redGo
  });
}

async function toggleSide(side: "red" | "black") {
  await game.setEngineSide(side);
}

async function moveNow() {
  await engine.moveNow();
}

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
  const wasAnalyzing = engine.analyzing && !game.engineSide;
  await engine.select(name);
  if (wasAnalyzing) {
    await engine.start(game.fen, game.history, {
      ply: game.history.length,
      redToMove: game.redGo
    });
  }
  if (game.engineSide) game.maybeTriggerEngineMove();
}

async function onMultipv(e: Event) {
  const n = Number((e.target as HTMLSelectElement).value);
  const wasAnalyzing = engine.analyzing && !game.engineSide;
  await engine.setMultipv(n);
  if (wasAnalyzing) {
    await engine.start(game.fen, game.history, {
      ply: game.history.length,
      redToMove: game.redGo
    });
  }
  if (game.engineSide) game.maybeTriggerEngineMove();
}

async function removeEngine() {
  if (!engine.selected) return;
  await engine.removeSelected();
  if (!engine.selected) {
    await game.stopAutoPlay();
  } else if (game.engineSide) {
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
      <h2 class="panel-title">引擎分析</h2>
    </header>

    <div class="engine-row">
      <select class="engine-select" :value="engine.selected ?? ''" @change="onSelect">
        <option value="" disabled>选择引擎</option>
        <option v-for="cfg in engineOptions" :key="cfg.name" :value="cfg.name">
          {{ cfg.name }}
        </option>
      </select>
      <button class="mini" type="button" :disabled="busy" @click="addEngine">添加</button>
      <button class="mini" type="button" :disabled="!engine.selected" @click="removeEngine">删除</button>
    </div>

    <div class="engine-row play-row">
      <button
        class="mini side"
        type="button"
        :class="{ active: game.engineSide === 'red' }"
        :disabled="!game.ready || !engine.selected"
        @click="toggleSide('red')"
      >
        引擎执红
      </button>
      <button
        class="mini side"
        type="button"
        :class="{ active: game.engineSide === 'black' }"
        :disabled="!game.ready || !engine.selected"
        @click="toggleSide('black')"
      >
        引擎执黑
      </button>
      <button
        class="mini"
        type="button"
        :disabled="!engine.awaitingMove"
        @click="moveNow"
      >
        立即走子
      </button>
    </div>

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
      <label v-if="engine.playModel !== 'infinite'" class="think-value">
        <input v-model.number="engine.playValue" type="number" min="1" />
        <span>{{ thinkUnit }}</span>
      </label>
    </div>

    <div class="engine-row">
      <button
        class="analyze"
        type="button"
        :class="{ active: engine.analyzing }"
        :disabled="busy || !game.ready || !!game.engineSide"
        @click="toggleAnalyze"
      >
        {{ engine.analyzing ? "停止分析" : "开始分析" }}
      </button>
      <label v-if="engine.selectedConfig?.options.MultiPV !== undefined" class="multipv">
        路数
        <select :value="String(engine.multipv)" @change="onMultipv">
          <option v-for="n in 5" :key="n" :value="String(n)">{{ n }}</option>
        </select>
      </label>
    </div>

    <p v-if="engine.error" class="panel-error">{{ engine.error }}</p>
    <p v-if="busy" class="panel-hint">正在探测引擎…</p>

    <div class="lines">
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
        {{ engine.engines.length ? "点击「开始分析」查看引擎意见" : "尚未添加引擎" }}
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
  min-height: 0;
  padding: 12px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid #3a3d43;
}

.panel-head {
  display: flex;
  align-items: center;
}

.panel-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 1px;
}

.engine-row {
  display: flex;
  gap: 8px;
  align-items: center;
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

.side.active {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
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

.analyze {
  flex: 1;
  padding: 6px 10px;
  border: 1px solid var(--accent);
  border-radius: 6px;
  background: transparent;
  color: var(--fg);
  font-size: 13px;
  cursor: pointer;
}

.analyze.active {
  background: var(--accent);
  color: #fff;
}

.analyze:disabled {
  opacity: 0.45;
  cursor: default;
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
