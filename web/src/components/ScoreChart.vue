<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useGameStore } from "../stores/game";
import { useManualStore } from "../stores/manual";
import { useNavStore } from "../stores/nav";

const game = useGameStore();
const manual = useManualStore();
const nav = useNavStore();
const wrap = ref<HTMLDivElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const tip = ref<HTMLDivElement | null>(null);
const tipText = ref("");

const DEFAULT_STEP = 300;
const RED_COLOR = "#f3622d";
const BLACK_COLOR = "#4aa8cf";
const GRID_COLOR = "#33363b";
const ZERO_COLOR = "#555960";
const LABEL_COLOR = "#9aa0a6";
const PAD_LEFT = 38;
const PAD_RIGHT = 10;
const PAD_TOP = 8;
const PAD_BOTTOM = 8;

interface Point {
  i: number;
  x: number;
  y: number;
  score: number;
}

let points: Point[] = [];
let ro: ResizeObserver | null = null;

// 刻度取 1/2/5×10^k 中不小于 v 的最小值，保证轴标签是整数。
function niceCeil(v: number): number {
  if (v <= 1) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const unit = v / exp;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * exp;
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

  const pw = w - PAD_LEFT - PAD_RIGHT;
  const ph = h - PAD_TOP - PAD_BOTTOM;
  if (pw <= 0 || ph <= 0) return;

  const scores = game.scores;
  let maxAbs = 0;
  for (const s of scores) {
    if (s != null && Math.abs(s) > maxAbs) maxAbs = Math.abs(s);
  }
  const step = maxAbs > 0 ? Math.max(1, niceCeil(maxAbs / 3)) : DEFAULT_STEP;
  const yOf = (score: number) => {
    const t = Math.max(-3, Math.min(3, score / step));
    return PAD_TOP + ((3 - t) / 6) * ph;
  };
  const zeroY = yOf(0);

  ctx.font = "10px 'Segoe UI', 'Microsoft YaHei UI', sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let t = -3; t <= 3; t++) {
    const y = yOf(step * t);
    ctx.strokeStyle = t === 0 ? ZERO_COLOR : GRID_COLOR;
    ctx.lineWidth = t === 0 ? 1.2 : 1;
    ctx.beginPath();
    ctx.moveTo(PAD_LEFT, y);
    ctx.lineTo(w - PAD_RIGHT, y);
    ctx.stroke();
    ctx.fillStyle = LABEL_COLOR;
    ctx.fillText(String(step * t), PAD_LEFT - 5, y);
  }

  const n = scores.length;
  const xOf = (i: number) => PAD_LEFT + (n <= 1 ? 0 : (i * pw) / (n - 1));
  points = [];
  scores.forEach((s, i) => {
    if (s == null) return;
    points.push({ i, x: xOf(i), y: yOf(s), score: s });
  });

  if (!points.length) {
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = LABEL_COLOR;
    ctx.fillText("走几步棋后，这里会画出局势曲线", PAD_LEFT + pw / 2, PAD_TOP + ph / 2);
    return;
  }

  // 当前回放步的竖向标记：scores 下标 0 为初始局面，第 k 步对应下标 k
  const currentIndex = Math.max(0, Math.min(n - 1, nav.cursor + 1));
  const currentX = xOf(currentIndex);
  ctx.save();
  ctx.strokeStyle = "rgba(230, 230, 230, 0.45)";
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(currentX, PAD_TOP);
  ctx.lineTo(currentX, PAD_TOP + ph);
  ctx.stroke();
  ctx.restore();

  // 零线上下分别填充：红方优势在上、黑方优势在下
  const area = new Path2D();
  area.moveTo(points[0].x, zeroY);
  for (const p of points) area.lineTo(p.x, p.y);
  area.lineTo(points[points.length - 1].x, zeroY);
  area.closePath();
  ctx.save();
  ctx.beginPath();
  ctx.rect(PAD_LEFT, PAD_TOP, pw, Math.max(0, zeroY - PAD_TOP));
  ctx.clip();
  const redFill = ctx.createLinearGradient(0, PAD_TOP, 0, zeroY);
  redFill.addColorStop(0, "rgba(243, 98, 45, 0.32)");
  redFill.addColorStop(1, "rgba(243, 98, 45, 0.03)");
  ctx.fillStyle = redFill;
  ctx.fill(area);
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.rect(PAD_LEFT, zeroY, pw, Math.max(0, PAD_TOP + ph - zeroY));
  ctx.clip();
  const blackFill = ctx.createLinearGradient(0, zeroY, 0, PAD_TOP + ph);
  blackFill.addColorStop(0, "rgba(74, 168, 207, 0.03)");
  blackFill.addColorStop(1, "rgba(74, 168, 207, 0.32)");
  ctx.fillStyle = blackFill;
  ctx.fill(area);
  ctx.restore();

  // 折线按优劣分段着色
  ctx.lineWidth = 1.8;
  ctx.lineJoin = "round";
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    ctx.strokeStyle = (a.score + b.score) / 2 >= 0 ? RED_COLOR : BLACK_COLOR;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  for (const p of points) {
    ctx.fillStyle = p.score >= 0 ? RED_COLOR : BLACK_COLOR;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2);
    ctx.fill();
  }

  // 当前步高亮
  const current = points.find((p) => p.i === currentIndex);
  if (current) {
    ctx.beginPath();
    ctx.arc(current.x, current.y, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = current.score >= 0 ? RED_COLOR : BLACK_COLOR;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#e6e6e6";
    ctx.stroke();
  }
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
  for (const p of points) {
    if (Math.abs(p.x - mx) <= 6) best = p;
  }
  if (!best) {
    hideTip();
    return;
  }
  const moveName = best.i > 0 ? manual.record[best.i - 1] : "";
  const label =
    best.i === 0
      ? "初始局面"
      : `第 ${best.i} 步${moveName ? ` ${moveName}` : ""}`;
  const side = best.score > 0 ? "红方优势" : best.score < 0 ? "黑方优势" : "均势";
  tipText.value = `${label}\n${side}评分: ${best.score > 0 ? "+" : ""}${best.score}`;
  tipEl.style.display = "block";
  const tw = tipEl.offsetWidth;
  let left = mx + 12;
  if (left + tw > el.clientWidth - 4) left = Math.max(4, mx - tw - 12);
  tipEl.style.left = `${left}px`;
  tipEl.style.top = `${Math.max(4, my - 46)}px`;
}

function onClick(e: MouseEvent) {
  const cv = canvas.value;
  if (!cv) return;
  const rect = cv.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const w = cv.clientWidth;
  const pw = w - PAD_LEFT - PAD_RIGHT;
  if (pw <= 0) return;
  const n = game.scores.length;
  if (n <= 0) return;
  const idx = Math.max(
    0,
    Math.min(n - 1, Math.round(((mx - PAD_LEFT) / pw) * (n - 1)))
  );
  void nav.jump(idx - 1);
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
watch(() => nav.cursor, () => draw());
watch(() => manual.open, () => draw());
</script>

<template>
  <section class="score-chart">
    <header class="chart-head">
      <h2 class="chart-title">局势图</h2>
    </header>
    <div
      ref="wrap"
      class="chart-wrap"
      @mousemove="onMove"
      @mouseleave="hideTip"
      @click="onClick"
    >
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
  cursor: pointer;
}

.chart-tip {
  position: absolute;
  display: none;
  padding: 5px 8px;
  border-radius: 5px;
  background: rgba(20, 21, 23, 0.94);
  border: 1px solid #3a3d43;
  color: var(--fg);
  font-size: 11px;
  line-height: 1.5;
  white-space: pre;
  pointer-events: none;
  z-index: 1;
}
</style>
