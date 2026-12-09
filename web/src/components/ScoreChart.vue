<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useGameStore } from "../stores/game";
import { useNavStore } from "../stores/nav";
import { useThemeStore } from "../stores/theme";
import { isMateScore } from "../utils/score";

const game = useGameStore();
const nav = useNavStore();
const theme = useThemeStore();
const wrap = ref<HTMLDivElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const hoverIndex = ref<number | null>(null);

const DEFAULT_STEP = 300;
const BLACK_COLOR = "#4aa8cf";
const PAD_LEFT = 34;
const PAD_RIGHT = 14;
const PAD_TOP = 20;
const PAD_BOTTOM = 24;

// 从主题变量取色，切换浅色/深色时曲线随之变色
function themeColor(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return value || fallback;
}

interface Point {
  i: number;
  x: number;
  y: number;
  score: number;
}

let points: Point[] = [];
let ro: ResizeObserver | null = null;

function niceCeil(v: number): number {
  if (v <= 1) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const unit = v / exp;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * exp;
}

function scoreLabel(score: number): string {
  if (isMateScore(score)) return score > 0 ? "红方绝杀" : "黑方绝杀";
  return score >= 0 ? `红分 +${score}` : `黑分 +${Math.abs(score)}`;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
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

  const lineColor = themeColor("--chart-line", "#b9bdc4");
  const redColor = themeColor("--danger", "#e34234");
  const gridColor = themeColor("--chart-grid", "#3a3d43");
  const zeroColor = themeColor("--chart-zero", "#555960");
  const labelColor = themeColor("--chart-label", "#9aa0a6");
  const markColor = themeColor("--chart-mark", "#1e90ff");
  const dotBg = themeColor("--chart-dot-bg", "#1e1f22");
  const dotStroke = themeColor("--chart-dot-stroke", "#e6e6e6");
  const tipBg = themeColor("--chart-tip-bg", "rgba(28, 29, 32, 0.95)");
  const tipBorder = themeColor("--chart-tip-border", "#4a4d52");

  const pw = w - PAD_LEFT - PAD_RIGHT;
  const ph = h - PAD_TOP - PAD_BOTTOM;
  if (pw <= 0 || ph <= 0) return;

  // 纵轴刻度只按普通评分算，绝杀分单独贴到顶/底边，否则整条曲线会被压成一条直线
  const scores = game.scores;
  let maxAbs = 0;
  for (const s of scores) {
    if (s == null || isMateScore(s)) continue;
    if (Math.abs(s) > maxAbs) maxAbs = Math.abs(s);
  }
  const step = maxAbs > 0 ? Math.max(1, niceCeil(maxAbs / 3)) : DEFAULT_STEP;
  const maxScore = step * 3;
  const yOf = (score: number) => {
    const t = Math.max(-3, Math.min(3, score / step));
    return PAD_TOP + ((3 - t) / 6) * ph;
  };
  const zeroY = yOf(0);

  ctx.font = "10px 'Segoe UI', 'Microsoft YaHei UI', sans-serif";
  ctx.textBaseline = "middle";

  // 是否已经有评估数据：没有的话空态里不该出现中间那条 0 线
  const hasData = scores.some((s) => s != null);

  // 横向网格：非零线用浅色虚线
  for (let t = -3; t <= 3; t++) {
    if (t === 0 && !hasData) continue;
    const y = yOf(step * t);
    ctx.save();
    ctx.strokeStyle = t === 0 ? zeroColor : gridColor;
    ctx.lineWidth = t === 0 ? 1.2 : 1;
    if (t !== 0) ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(PAD_LEFT, y);
    ctx.lineTo(w - PAD_RIGHT, y);
    ctx.stroke();
    ctx.restore();
  }

  // 纵轴文字：红 / +max / 0 / -max / 黑
  ctx.textAlign = "right";
  ctx.fillStyle = redColor;
  ctx.fillText("红", PAD_LEFT - 6, PAD_TOP - 13);
  ctx.fillStyle = labelColor;
  ctx.fillText(`+${maxScore}`, PAD_LEFT - 6, PAD_TOP);
  ctx.fillText("0", PAD_LEFT - 6, zeroY);
  ctx.fillText(`-${maxScore}`, PAD_LEFT - 6, yOf(-maxScore));
  ctx.fillStyle = labelColor;
  ctx.fillText("黑", PAD_LEFT - 6, PAD_TOP + ph + 12);

  const n = scores.length;
  const xOf = (i: number) => PAD_LEFT + (n <= 1 ? 0 : (i * pw) / (n - 1));
  points = [];
  scores.forEach((s, i) => {
    if (s == null) return;
    points.push({ i, x: xOf(i), y: yOf(s), score: s });
  });

  if (!points.length) {
    ctx.textAlign = "center";
    ctx.fillStyle = labelColor;
    ctx.fillText("走几步棋后，这里会画出局势曲线", PAD_LEFT + pw / 2, PAD_TOP + ph / 2);
    return;
  }

  // 横轴步数与棋谱一致：1 步 = 红黑各走一手（两个半回合）
  const spacing = n > 1 ? pw / (n - 1) : pw;
  const moveCount = Math.ceil((n - 1) / 2);
  const moveSpacing = spacing * 2;
  const every = moveSpacing >= 22 ? 1 : moveSpacing >= 11 ? 2 : 3;
  ctx.textAlign = "center";
  ctx.fillStyle = labelColor;
  let lastLabelX = -Infinity;
  for (let k = 1; k <= moveCount; k++) {
    if (k % every !== 0 && k !== moveCount) continue;
    const redPly = 2 * k - 1;
    const blackPly = Math.min(2 * k, n - 1);
    const x = (xOf(redPly) + xOf(blackPly)) / 2;
    // 与上一个标签太近时跳过，避免数字重叠
    if (x - lastLabelX < 16) continue;
    ctx.fillText(String(k), x, PAD_TOP + ph + 12);
    lastLabelX = x;
  }

  // 红色优势区域填充（零线以上）
  const area = new Path2D();
  area.moveTo(points[0].x, zeroY);
  for (const p of points) area.lineTo(p.x, p.y);
  area.lineTo(points[points.length - 1].x, zeroY);
  area.closePath();
  ctx.save();
  ctx.beginPath();
  ctx.rect(PAD_LEFT, PAD_TOP, pw, Math.max(0, zeroY - PAD_TOP));
  ctx.clip();
  const fill = ctx.createLinearGradient(0, PAD_TOP, 0, zeroY);
  fill.addColorStop(0, "rgba(227, 66, 52, 0.22)");
  fill.addColorStop(1, "rgba(227, 66, 52, 0.02)");
  ctx.fillStyle = fill;
  ctx.fill(area);
  ctx.restore();

  // 曲线
  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 1.6;
  ctx.lineJoin = "round";
  ctx.beginPath();
  points.forEach((p, idx) => {
    if (idx === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  });
  ctx.stroke();

  // 当前/悬停步：蓝色虚线 + 圆点 + 分数标签
  const currentIndex = Math.max(0, Math.min(n - 1, nav.cursor + 1));
  const displayIndex = hoverIndex.value ?? currentIndex;
  const active = points.find((p) => p.i === displayIndex);
  if (active) {
    ctx.save();
    ctx.strokeStyle = markColor;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(active.x, PAD_TOP);
    ctx.lineTo(active.x, PAD_TOP + ph);
    ctx.stroke();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(active.x, active.y, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = dotBg;
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = dotStroke;
    ctx.stroke();

    const text = scoreLabel(active.score);
    ctx.font = "11px 'Segoe UI', 'Microsoft YaHei UI', sans-serif";
    const tw = ctx.measureText(text).width + 16;
    const bx = Math.max(PAD_LEFT, Math.min(w - PAD_RIGHT - tw, active.x - tw / 2));
    const by = active.y + 10;
    roundRect(ctx, bx, by, tw, 22, 6);
    ctx.fillStyle = tipBg;
    ctx.fill();
    ctx.strokeStyle = tipBorder;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = active.score >= 0 ? redColor : BLACK_COLOR;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, bx + tw / 2, by + 11);
  }
}

function onMove(e: MouseEvent) {
  const cv = canvas.value;
  if (!cv || !points.length) return;
  const rect = cv.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  let best: Point | null = null;
  let bestDist = 10;
  for (const p of points) {
    const d = Math.abs(p.x - mx);
    if (d < bestDist) {
      best = p;
      bestDist = d;
    }
  }
  const next = best ? best.i : null;
  if (next !== hoverIndex.value) {
    hoverIndex.value = next;
    draw();
  }
}

function onLeave() {
  hoverIndex.value = null;
  draw();
}

function onClick(e: MouseEvent) {
  const cv = canvas.value;
  if (!cv) return;
  const rect = cv.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const pw = cv.clientWidth - PAD_LEFT - PAD_RIGHT;
  if (pw <= 0) return;
  const n = game.scores.length;
  if (n <= 0) return;
  const idx = Math.max(0, Math.min(n - 1, Math.round(((mx - PAD_LEFT) / pw) * (n - 1))));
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
watch(() => theme.resolved, () => draw());
</script>

<template>
  <section class="score-chart">
    <div ref="wrap" class="chart-wrap" @mousemove="onMove" @mouseleave="onLeave" @click="onClick">
      <canvas ref="canvas" class="chart-canvas"></canvas>
    </div>
  </section>
</template>

<style scoped>
.score-chart {
  /* 棋盘优先：局势图只占预留高度，让棋盘把剩余高度全部吃掉；
     只有当棋盘被宽度卡住、长不高时，多出来的高度才会被它撑开。 */
  flex: 1 1 0;
  min-height: 100px;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 10px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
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
</style>
