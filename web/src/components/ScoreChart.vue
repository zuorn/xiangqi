<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useGameStore } from "../stores/game";

const game = useGameStore();
const wrap = ref<HTMLDivElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const tip = ref<HTMLDivElement | null>(null);
const tipText = ref("");

const FIRST_SEGMENT_SCORE = 333;
const SECOND_SEGMENT_SCORE = 900;
const MAX_SCORE = 9999;
const LINE_COLOR = "#f3622d";
const GRID_COLOR = "#33363b";
const ZERO_COLOR = "#4a4d52";
const LABEL_COLOR = "#9aa0a6";

interface Point {
  i: number;
  x: number;
  y: number;
  score: number;
}

let points: Point[] = [];
let ro: ResizeObserver | null = null;

function toAxisValue(score: number): number {
  const magnitude = Math.min(Math.abs(score), MAX_SCORE);
  let position: number;
  if (magnitude <= FIRST_SEGMENT_SCORE) {
    position = magnitude / FIRST_SEGMENT_SCORE;
  } else if (magnitude <= SECOND_SEGMENT_SCORE) {
    position =
      1 +
      (magnitude - FIRST_SEGMENT_SCORE) /
        (SECOND_SEGMENT_SCORE - FIRST_SEGMENT_SCORE);
  } else {
    position =
      2 + (magnitude - SECOND_SEGMENT_SCORE) / (MAX_SCORE - SECOND_SEGMENT_SCORE);
  }
  return Math.sign(score) * position;
}

function toScore(axis: number): number {
  const position = Math.min(Math.abs(axis), 3);
  let score: number;
  if (position <= 1) {
    score = position * FIRST_SEGMENT_SCORE;
  } else if (position <= 2) {
    score =
      FIRST_SEGMENT_SCORE +
      (position - 1) * (SECOND_SEGMENT_SCORE - FIRST_SEGMENT_SCORE);
  } else {
    score =
      SECOND_SEGMENT_SCORE + (position - 2) * (MAX_SCORE - SECOND_SEGMENT_SCORE);
  }
  return Math.sign(axis) * score;
}

function draw() {
  const el = wrap.value;
  const cv = canvas.value;
  if (!el || !cv) return;
  const w = el.clientWidth;
  const h = el.clientHeight;
  if (!w || !h) return;
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    cv.style.width = `${w}px`;
    cv.style.height = `${h}px`;
  }
  const ctx = cv.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const left = 38;
  const right = 10;
  const top = 8;
  const bottom = 8;
  const pw = w - left - right;
  const ph = h - top - bottom;
  if (pw <= 0 || ph <= 0) return;
  const clamp = (v: number) => Math.max(-3, Math.min(3, v));
  const yOf = (axis: number) => top + ((3 - clamp(axis)) / 6) * ph;

  ctx.font = "10px 'Segoe UI', 'Microsoft YaHei UI', sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let t = -3; t <= 3; t++) {
    const y = yOf(t);
    ctx.strokeStyle = t === 0 ? ZERO_COLOR : GRID_COLOR;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(w - right, y);
    ctx.stroke();
    ctx.fillStyle = LABEL_COLOR;
    ctx.fillText(String(Math.round(toScore(t))), left - 5, y);
  }

  const scores = game.scores;
  const n = scores.length;
  const xOf = (i: number) => left + (n <= 1 ? 0 : (i * pw) / (n - 1));
  points = [];
  scores.forEach((s, i) => {
    if (s == null) return;
    points.push({ i, x: xOf(i), y: yOf(toAxisValue(s)), score: s });
  });

  if (!points.length) {
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = LABEL_COLOR;
    ctx.fillText("暂无评分：开启分析或引擎对弈后生成", left + pw / 2, top + ph / 2);
    return;
  }

  ctx.strokeStyle = LINE_COLOR;
  ctx.lineWidth = 1;
  ctx.beginPath();
  points.forEach((p, idx) => {
    if (idx === 0) {
      ctx.moveTo(p.x, p.y);
    } else {
      ctx.lineTo(p.x, p.y);
    }
  });
  ctx.stroke();

  ctx.fillStyle = LINE_COLOR;
  for (const p of points) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 2, 0, Math.PI * 2);
    ctx.fill();
  }
  const last = points[points.length - 1];
  ctx.beginPath();
  ctx.arc(last.x, last.y, 3.5, 0, Math.PI * 2);
  ctx.fill();
}

function hideTip() {
  if (tip.value) tip.value.style.display = "none";
}

function onMove(e: MouseEvent) {
  const el = wrap.value;
  const cv = canvas.value;
  const tipEl = tip.value;
  if (!el || !cv || !tipEl) return;
  const rect = cv.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  let best: Point | null = null;
  let bestDist = 10;
  for (const p of points) {
    const d = Math.hypot(p.x - mx, p.y - my);
    if (d < bestDist) {
      best = p;
      bestDist = d;
    }
  }
  if (!best) {
    hideTip();
    return;
  }
  const step = best.i === 0 ? "初始局面" : `第 ${best.i} 步`;
  tipText.value = `${step}\n分数: ${best.score}`;
  tipEl.style.display = "block";
  const tw = tipEl.offsetWidth;
  let left = mx + 12;
  if (left + tw > el.clientWidth - 4) {
    left = Math.max(4, mx - tw - 12);
  }
  tipEl.style.left = `${left}px`;
  tipEl.style.top = `${Math.max(4, my - 40)}px`;
}

onMounted(() => {
  ro = new ResizeObserver(() => draw());
  if (wrap.value) ro.observe(wrap.value);
  draw();
});

onBeforeUnmount(() => {
  ro?.disconnect();
  ro = null;
});

watch(() => game.scores, () => draw(), { deep: true });
</script>

<template>
  <section class="score-chart">
    <header class="chart-head">
      <h2 class="chart-title">局势图</h2>
    </header>
    <div ref="wrap" class="chart-wrap" @mousemove="onMove" @mouseleave="hideTip">
      <canvas ref="canvas" class="chart-canvas"></canvas>
      <div ref="tip" class="chart-tip">{{ tipText }}</div>
    </div>
  </section>
</template>

<style scoped>
.score-chart {
  flex: 1 1 80px;
  min-height: 80px;
  width: min(100%, var(--board-w, 100%));
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid #3a3d43;
}

.chart-head {
  display: flex;
  align-items: center;
}

.chart-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 1px;
}

.chart-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
}

.chart-canvas {
  display: block;
  width: 100%;
  height: 100%;
}

.chart-tip {
  position: absolute;
  display: none;
  padding: 4px 8px;
  border-radius: 5px;
  background: rgba(20, 21, 23, 0.92);
  border: 1px solid #3a3d43;
  color: var(--fg);
  font-size: 11px;
  line-height: 1.5;
  white-space: pre;
  pointer-events: none;
  z-index: 1;
}
</style>
