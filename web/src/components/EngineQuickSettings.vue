<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useEngineStore } from "../stores/engine";
import { useGameStore } from "../stores/game";

const props = defineProps<{ top: number; left: number }>();
const emit = defineEmits<{
  (e: "close"): void;
  (e: "open-settings"): void;
}>();

const engine = useEngineStore();
const game = useGameStore();
const root = ref<HTMLElement | null>(null);
const busy = ref(false);

/* ---------------- 分析速度：三档预设 = 线程数 + 内存 ---------------- */

const speedPresets = [
  { label: "省电", threads: 1, hash: 128 },
  { label: "均衡", threads: 4, hash: 256 },
  { label: "最快", threads: 12, hash: 512 }
];

function optionNumber(names: string[], fallback: number): number {
  const opts = engine.selectedConfig?.options;
  if (!opts) return fallback;
  const key = Object.keys(opts).find((k) =>
    names.some((n) => k.toLowerCase() === n.toLowerCase())
  );
  const v = key ? Number(opts[key]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const threadsValue = computed(() => optionNumber(["threads"], 1));
const hashValue = computed(() => optionNumber(["hash", "hashsize"], 16));

const speedIndex = computed(() =>
  speedPresets.findIndex(
    (p) => p.threads === threadsValue.value && p.hash === hashValue.value
  )
);

/** 未命中任何预设时，按线程数把滑块停在最近的刻度上 */
const sliderIndex = computed(() => {
  if (speedIndex.value >= 0) return speedIndex.value;
  const t = threadsValue.value;
  return t <= 2 ? 0 : t <= 6 ? 1 : 2;
});

const fillPct = computed(() => `${sliderIndex.value * 50}%`);

const speedText = computed(() => {
  const label =
    speedIndex.value >= 0 ? speedPresets[speedIndex.value].label : "自定义";
  return `${label} · ${threadsValue.value} 线程 · ${hashValue.value} MB`;
});

async function restartIfNeeded() {
  if (game.autoPlaying) {
    game.maybeTriggerEngineMove();
  }
}

async function applySpeed(index: number) {
  if (!engine.selected || busy.value) return;
  const preset = speedPresets[index];
  busy.value = true;
  const wasAnalyzing = engine.analyzing;
  await engine.setOption("Threads", String(preset.threads));
  await engine.setOption("Hash", String(preset.hash));
  busy.value = false;
  if (wasAnalyzing) {
    await engine.start(game.fen, game.history, {
      ply: game.history.length,
      redToMove: game.redGo
    });
  }
  await restartIfNeeded();
}

function onTrack(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement;
  const rect = el.getBoundingClientRect();
  const ratio = (e.clientX - rect.left) / rect.width;
  const index = Math.max(0, Math.min(2, Math.floor(ratio * 3)));
  void applySpeed(index);
}

/* ---------------- 同时看几条变化（MultiPV） ---------------- */

const MPV_OPTIONS = [1, 2, 3, 5];

const multipvAvailable = computed(
  () => engine.selectedConfig?.options.MultiPV !== undefined
);

const multipvValue = computed(() => engine.multipv);

const multipvCustom = computed(
  () => !MPV_OPTIONS.includes(multipvValue.value) && multipvAvailable.value
);

async function setMultipv(n: number) {
  if (!engine.selected) return;
  const clamped = Math.min(10, Math.max(1, Math.round(n)));
  const wasAnalyzing = engine.analyzing;
  await engine.setMultipv(clamped);
  if (wasAnalyzing) {
    await engine.start(game.fen, game.history, {
      ply: game.history.length,
      redToMove: game.redGo
    });
  }
  await restartIfNeeded();
}

function onMultipvInput(e: Event) {
  const v = Number((e.target as HTMLInputElement).value);
  if (!Number.isFinite(v)) return;
  void setMultipv(v);
}

/* ---------------- AI 每步想多久 ---------------- */

const TIME_PRESETS = [1, 3, 10];

const thinkSeconds = computed(() => Math.round(engine.playValue / 100) / 10);

const timeSelected = computed(() => {
  if (engine.playModel !== "time") return null;
  const hit = TIME_PRESETS.find((s) => Math.abs(thinkSeconds.value - s) < 0.05);
  return hit ?? "custom";
});

function applySeconds(secs: number) {
  engine.playModel = "time";
  engine.playValue = Math.max(100, Math.round(secs * 1000));
  engine.saveThink();
  if (game.autoPlaying) game.maybeTriggerEngineMove();
}

function onSecondsInput(e: Event) {
  const v = Number((e.target as HTMLInputElement).value);
  if (!Number.isFinite(v) || v <= 0) return;
  applySeconds(Math.min(600, Math.max(0.1, v)));
}

function onCustomSeconds() {
  // 已经是预设档时，点「自定义」给一个非预设值，好把输入框露出来
  const known = TIME_PRESETS.some((s) => Math.abs(thinkSeconds.value - s) < 0.05);
  applySeconds(known ? 5 : thinkSeconds.value);
}

const thinkModelLabel = computed(() => {
  switch (engine.playModel) {
    case "depth":
      return "当前按固定深度思考";
    case "nodes":
      return "当前按固定节点思考";
    case "infinite":
      return "当前为无限思考";
    default:
      return "";
  }
});

/* ---------------- 后台思考 ---------------- */

function setBackground(on: boolean) {
  engine.background = on;
  engine.saveThink();
  if (!on && engine.analyzing && !engine.awaitingMove && !game.autoPlaying) {
    engine.stop();
  }
  if (on && game.autoPlaying && !engine.analyzing) game.maybeTriggerEngineMove();
}

/* ---------------- 关闭逻辑 ---------------- */

function onDocPointer(e: PointerEvent) {
  const target = e.target as HTMLElement | null;
  if (!target) return;
  if (root.value && !root.value.contains(target)) emit("close");
}

function onKey(e: KeyboardEvent) {
  if (e.key === "Escape") emit("close");
}

function onViewportChange() {
  emit("close");
}

onMounted(() => {
  document.addEventListener("pointerdown", onDocPointer, true);
  document.addEventListener("keydown", onKey);
  window.addEventListener("resize", onViewportChange);
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocPointer, true);
  document.removeEventListener("keydown", onKey);
  window.removeEventListener("resize", onViewportChange);
});
</script>

<template>
  <Teleport to="body">
    <div
      ref="root"
      class="qpop"
      :style="{ top: `${props.top}px`, left: `${props.left}px` }"
    >
      <section class="qsec">
        <div class="qhead">
          <span class="qtitle">分析速度</span>
          <span class="qsum blue">{{ speedText }}</span>
        </div>
        <div class="qtrack" @pointerdown="onTrack">
          <div class="qtrack-fill" :style="{ width: fillPct }"></div>
          <div class="qknob" :style="{ left: fillPct }"></div>
        </div>
        <div class="qstops">
          <button
            v-for="(p, i) in speedPresets"
            :key="p.label"
            class="qstop"
            :class="{ on: speedIndex === i, 'qstop--last': i === 2 }"
            type="button"
            :disabled="!engine.selected"
            @click="applySpeed(i)"
          >
            {{ p.label }}
          </button>
        </div>
      </section>

      <section class="qsec">
        <div class="qhead">
          <span class="qtitle">同时看几条变化</span>
          <span class="qsum orange">{{ multipvValue }} 条</span>
        </div>
        <div class="qchips">
          <button
            v-for="n in MPV_OPTIONS"
            :key="n"
            class="qchip"
            :class="{ on: multipvValue === n, orange: multipvValue === n }"
            type="button"
            :disabled="!engine.selected || !multipvAvailable"
            @click="setMultipv(n)"
          >
            {{ n }}<span v-if="n === 1" class="rec">推荐</span>
          </button>
          <button
            class="qchip"
            :class="{ on: multipvCustom, orange: multipvCustom }"
            type="button"
            :disabled="!engine.selected || !multipvAvailable"
            @click="setMultipv(multipvCustom ? multipvValue : 4)"
          >
            自定义
          </button>
        </div>
        <div v-if="multipvCustom" class="qinput-row">
          <input
            class="qnum"
            type="number"
            min="1"
            max="10"
            :value="multipvValue"
            @change="onMultipvInput"
          />
          <span class="qunit">条</span>
        </div>
        <div v-if="multipvValue > 1" class="qhint">
          <span class="qhint-text">棋力会明显下降，每条都算得更浅</span>
          <button class="qlink" type="button" @click="setMultipv(1)">
            改回 1 条
          </button>
        </div>
      </section>

      <section class="qsec">
        <div class="qhead">
          <span class="qtitle">AI 每步想多久</span>
          <span class="qsum blue">{{ thinkSeconds }} 秒</span>
        </div>
        <div class="qchips">
          <button
            v-for="s in TIME_PRESETS"
            :key="s"
            class="qchip"
            :class="{ on: timeSelected === s }"
            type="button"
            @click="applySeconds(s)"
          >
            {{ s }} 秒
          </button>
          <button
            class="qchip"
            :class="{ on: timeSelected === 'custom' }"
            type="button"
            @click="onCustomSeconds"
          >
            自定义
          </button>
        </div>
        <div v-if="timeSelected === 'custom'" class="qinput-row">
          <input
            class="qnum"
            type="number"
            min="0.1"
            max="600"
            step="0.5"
            :value="thinkSeconds"
            @change="onSecondsInput"
          />
          <span class="qunit">秒</span>
        </div>
        <p v-if="thinkModelLabel" class="qnote">{{ thinkModelLabel }}</p>
      </section>

      <section class="qsec last">
        <div class="qrow">
          <div class="qrow-text">
            <span class="qtitle">后台思考</span>
            <span class="qhint-text">轮到手走棋也会一直分析不会停止</span>
          </div>
          <button
            class="qswitch"
            :class="{ on: engine.background }"
            type="button"
            role="switch"
            :aria-checked="engine.background"
            @click="setBackground(!engine.background)"
          >
            <span class="qswitch-dot"></span>
          </button>
        </div>
      </section>

      <button class="qmore" type="button" @click="emit('open-settings')">
        引擎、深度等更多设置
        <span class="qarrow">›</span>
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.qpop {
  position: fixed;
  z-index: 1300;
  width: 300px;
  display: flex;
  flex-direction: column;
  padding: 4px 0 0;
  border-radius: 12px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.18), 0 2px 6px rgba(0, 0, 0, 0.08);
  overflow-y: auto;
  font-size: 12px;
}

.qsec {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 13px 14px;
  border-bottom: 1px solid var(--border);
}

.qsec.last {
  border-bottom: 0;
}

.qhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.qtitle {
  font-size: 13px;
  font-weight: 600;
  color: var(--fg);
}

.qsum {
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.qsum.blue {
  color: #7fa8ff;
}

.qsum.orange {
  color: #f0a35e;
}

:root[data-theme="light"] .qsum.blue {
  color: #2c6ef2;
}

:root[data-theme="light"] .qsum.orange {
  color: #e8822b;
}

/* 三档滑块 */
.qtrack {
  position: relative;
  height: 22px;
  margin: 2px 10px 0;
  cursor: pointer;
}

.qtrack::before {
  content: "";
  position: absolute;
  top: 50%;
  left: 0;
  right: 0;
  height: 3px;
  margin-top: -1.5px;
  border-radius: 2px;
  background: var(--divider);
}

.qtrack-fill {
  position: absolute;
  top: 50%;
  left: 0;
  height: 3px;
  margin-top: -1.5px;
  border-radius: 2px;
  background: #4f86f7;
  transition: width 0.18s ease;
}

:root[data-theme="light"] .qtrack-fill {
  background: #2c6ef2;
}

.qknob {
  position: absolute;
  top: 50%;
  width: 14px;
  height: 14px;
  margin: -7px 0 0 -7px;
  border-radius: 50%;
  background: var(--bg-panel);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.12), 0 2px 5px rgba(0, 0, 0, 0.16);
  transition: left 0.18s ease;
  pointer-events: none;
}

.qstops {
  display: flex;
  justify-content: space-between;
  padding: 0 2px;
}

.qstop {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fg-dim);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.qstop:hover:not(:disabled) {
  color: var(--fg);
}

.qstop.on {
  color: #7fa8ff;
  font-weight: 600;
}

:root[data-theme="light"] .qstop.on,
:root[data-theme="light"] .qstop--last.on {
  color: #2c6ef2;
}

/* 分段选择 */
.qchips {
  display: flex;
  align-items: stretch;
  gap: 2px;
  padding: 3px;
  border-radius: 9px;
  background: var(--bg-sunken);
}

.qchip {
  flex: 1 1 0;
  min-width: 0;
  height: 32px;
  padding: 0 2px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--fg-dim);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s ease, box-shadow 0.15s ease;
}

.qchip:hover:not(:disabled):not(.on) {
  color: var(--fg);
}

.qchip:disabled {
  opacity: 0.45;
  cursor: default;
}

.qchip.on {
  background: var(--bg-panel);
  color: #7fa8ff;
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
}

.qchip.on.orange {
  color: #f0a35e;
}

:root[data-theme="light"] .qchip.on {
  color: #2c6ef2;
}

:root[data-theme="light"] .qchip.on.orange {
  color: #e8822b;
}

.rec {
  margin-left: 3px;
  font-size: 10px;
  font-weight: 500;
  color: #7fa8ff;
}

:root[data-theme="light"] .rec {
  color: #2c6ef2;
}

/* 自定义输入 */
.qinput-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.qnum {
  width: 76px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-sunken);
  color: var(--fg);
  font: inherit;
  font-size: 12px;
  outline: none;
}

.qnum:focus {
  border-color: var(--border-strong);
  box-shadow: 0 0 0 2px var(--focus-ring);
}

.qunit {
  font-size: 11px;
  color: var(--fg-dim);
}

.qhint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.qhint-text {
  font-size: 11.5px;
  line-height: 1.5;
  color: #f0a35e;
}

:root[data-theme="light"] .qhint-text {
  color: #e8822b;
}

.qlink {
  padding: 0;
  border: 0;
  background: transparent;
  color: #7fa8ff;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}

.qlink:hover {
  text-decoration: underline;
}

:root[data-theme="light"] .qlink {
  color: #2c6ef2;
}

.qnote {
  margin: 0;
  font-size: 11px;
  color: var(--fg-dim);
}

/* 后台思考 */
.qrow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.qrow-text {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.qhint-text.gray,
.qrow-text .qhint-text {
  color: var(--fg-dim);
}

:root[data-theme="light"] .qrow-text .qhint-text {
  color: var(--fg-dim);
}

.qswitch {
  flex: 0 0 auto;
  position: relative;
  width: 38px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 10px;
  background: #3b3f46;
  box-shadow: inset 0 0 0 1px #474b53;
  cursor: pointer;
  transition: background 0.15s ease;
}

.qswitch.on {
  background: #4f86f7;
  box-shadow: none;
}

:root[data-theme="light"] .qswitch {
  background: #dde1e9;
  box-shadow: inset 0 0 0 1px #ccd1db;
}

:root[data-theme="light"] .qswitch-dot {
  background: #8b93a1;
}

:root[data-theme="light"] .qswitch.on {
  background: #2c6ef2;
  box-shadow: none;
}

.qswitch-dot {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #a9aeb8;
  transition: left 0.15s ease, background 0.15s ease;
}

.qswitch.on .qswitch-dot {
  left: 21px;
  background: #fff;
}

.qmore {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 10px 12px 11px;
  border: 0;
  border-top: 1px solid var(--border);
  background: transparent;
  color: var(--fg-dim);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.qmore:hover {
  color: var(--fg);
}

.qarrow {
  font-size: 12px;
}
</style>


















