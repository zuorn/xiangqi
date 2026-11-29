<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { CellPoint, StepPair } from "../stores/game";

const props = defineProps<{
  rows: string[];
  selected: CellPoint | null;
  lastStep: StepPair | null;
  flipped?: boolean;
  tips?: { rank: number; from: CellPoint; to: CellPoint }[];
}>();

const emit = defineEmits<{
  (e: "cell-click", x: number, y: number): void;
}>();

const PIECE = 72;
const PADDING = PIECE / 6;
const POS = PADDING + PIECE / 2;
const W = 2 * PADDING + PIECE * 9;
const H = 2 * PADDING + PIECE * 10;

const RED = "#AD1A02";
const BLACK = "#167B7F";
const PREV_MARK = "#bf242a";
const SELECT_MARK = "#0000FF";
const TIP_FIRST = "#800080";
const TIP_OTHER = "#008000";

const WORDS: Record<string, string> = {
  r: "车", n: "马", b: "象", a: "士", k: "将", c: "炮", p: "卒",
  R: "车", N: "马", B: "相", A: "仕", K: "帅", C: "炮", P: "兵"
};

const canvas = ref<HTMLCanvasElement | null>(null);
let ctx: CanvasRenderingContext2D | null = null;
let boardImage: HTMLImageElement | null = null;
let ro: ResizeObserver | null = null;
let viewScale = 1;

const CHART_MIN = 80;
const GAP = 6;
const MAX_SCALE = 2;

// 棋盘坐标 → 屏幕坐标：翻转时左右、上下同时镜像（棋子和标记保持正向）。
function viewX(x: number): number {
  return props.flipped ? 8 - x : x;
}

function viewY(y: number): number {
  return props.flipped ? 9 - y : y;
}

function chartReserved(col: HTMLElement): number {
  const raw = getComputedStyle(col).getPropertyValue("--chart-h");
  const v = parseFloat(raw);
  return Number.isFinite(v) && v > 0 ? v : CHART_MIN;
}

function fit() {
  const el = canvas.value;
  const area = el?.parentElement;
  const col = area?.closest<HTMLElement>(".board-col");
  if (!el || !area || !col) return;
  const nav = col.querySelector<HTMLElement>(".nav-bar");
  const splitter = col.querySelector<HTMLElement>(".chart-splitter");
  const rect = col.getBoundingClientRect();
  const availW = rect.width;
  const availH =
    rect.height -
    (nav?.offsetHeight ?? 34) -
    (splitter?.offsetHeight ?? 0) -
    GAP * 3 -
    chartReserved(col);
  if (!(availW > 0) || !(availH > 0)) return;
  const scale = Math.min(availW / W, availH / H, MAX_SCALE);
  if (!(scale > 0)) return;
  viewScale = scale;
  const cssW = W * scale;
  const cssH = H * scale;
  el.style.width = `${cssW}px`;
  el.style.height = `${cssH}px`;
  area.style.flex = "0 0 auto";
  area.style.height = `${cssH}px`;
  col.style.setProperty("--board-w", `${cssW}px`);
  const dpr = window.devicePixelRatio || 1;
  const bw = Math.round(cssW * dpr);
  const bh = Math.round(cssH * dpr);
  if (el.width !== bw || el.height !== bh) {
    el.width = bw;
    el.height = bh;
    draw();
  }
}

function drawStars(c: CanvasRenderingContext2D, x: number, y: number, style: string) {
  const offset = PIECE / 16;
  const len = PIECE / 6;
  const polyline = (pts: number[]) => {
    c.beginPath();
    c.moveTo(pts[0], pts[1]);
    c.lineTo(pts[2], pts[3]);
    c.lineTo(pts[4], pts[5]);
    c.stroke();
  };
  if (style.includes("l")) {
    polyline([x - offset - len, y - offset, x - offset, y - offset, x - offset, y - offset - len]);
    polyline([x - offset - len, y + offset, x - offset, y + offset, x - offset, y + offset + len]);
  }
  if (style.includes("r")) {
    polyline([x + offset + len, y - offset, x + offset, y - offset, x + offset, y - offset - len]);
    polyline([x + offset + len, y + offset, x + offset, y + offset, x + offset, y + offset + len]);
  }
}

function drawBoardLines(c: CanvasRenderingContext2D) {
  c.strokeStyle = "#000000";
  c.globalAlpha = 0.75;
  c.lineWidth = PIECE / 40;
  c.strokeRect(POS - PADDING / 2, POS - PADDING / 2, PIECE * 8 + PADDING, PIECE * 9 + PADDING);
  c.globalAlpha = 1;
  c.lineWidth = PIECE / 80;
  c.strokeRect(POS, POS, PIECE * 8, PIECE * 9);

  for (let i = 1; i < 9; i++) {
    c.beginPath();
    c.moveTo(POS, POS + PIECE * i);
    c.lineTo(POS + PIECE * 8, POS + PIECE * i);
    c.stroke();
  }
  for (let i = 1; i < 8; i++) {
    c.beginPath();
    c.moveTo(POS + PIECE * i, POS);
    c.lineTo(POS + PIECE * i, POS + PIECE * 4);
    c.stroke();
    c.beginPath();
    c.moveTo(POS + PIECE * i, POS + PIECE * 5);
    c.lineTo(POS + PIECE * i, POS + PIECE * 9);
    c.stroke();
  }

  const diagonal = (x1: number, y1: number, x2: number, y2: number) => {
    c.beginPath();
    c.moveTo(x1, y1);
    c.lineTo(x2, y2);
    c.stroke();
  };
  diagonal(POS + PIECE * 3, POS, POS + PIECE * 5, POS + PIECE * 2);
  diagonal(POS + PIECE * 3, POS + PIECE * 2, POS + PIECE * 5, POS);
  diagonal(POS + PIECE * 3, POS + PIECE * 9, POS + PIECE * 5, POS + PIECE * 7);
  diagonal(POS + PIECE * 3, POS + PIECE * 7, POS + PIECE * 5, POS + PIECE * 9);

  for (let i = 0; i < 9; i += 2) {
    const style = i === 0 ? "r" : i === 8 ? "l" : "lr";
    drawStars(c, POS + PIECE * i, POS + PIECE * 3, style);
    drawStars(c, POS + PIECE * i, POS + PIECE * 6, style);
  }
  for (let i = 1; i < 9; i += 6) {
    drawStars(c, POS + PIECE * i, POS + PIECE * 2, "lr");
    drawStars(c, POS + PIECE * i, POS + PIECE * 7, "lr");
  }
}

function drawCenterText(c: CanvasRenderingContext2D) {
  const size = PIECE / 2.5;
  c.font = `${size}px "Microsoft YaHei UI", "Segoe UI", sans-serif`;
  c.fillStyle = "#000000";
  c.globalAlpha = 0.55;
  const baseline = POS + 4.5 * PIECE + size / 3.6;
  c.fillText("楚", POS + 2 * PIECE - size, baseline);
  c.fillText("河", POS + 3 * PIECE - size, baseline);
  c.fillText("汉", POS + 5 * PIECE, baseline);
  c.fillText("界", POS + 6 * PIECE, baseline);
  c.globalAlpha = 1;
}

function drawRemark(c: CanvasRenderingContext2D, x: number, y: number, isPrev: boolean) {
  const px = POS + PIECE * viewX(x);
  const py = POS + PIECE * viewY(y);
  const len = PIECE / 1.08;
  const tick = len / 6;
  c.strokeStyle = isPrev ? PREV_MARK : SELECT_MARK;
  c.lineWidth = PIECE / 25;
  const polyline = (pts: number[]) => {
    c.beginPath();
    c.moveTo(pts[0], pts[1]);
    c.lineTo(pts[2], pts[3]);
    c.lineTo(pts[4], pts[5]);
    c.stroke();
  };
  polyline([px - len / 2 + tick, py - len / 2, px - len / 2, py - len / 2, px - len / 2, py - len / 2 + tick]);
  polyline([px - len / 2 + tick, py + len / 2, px - len / 2, py + len / 2, px - len / 2, py + len / 2 - tick]);
  polyline([px + len / 2 - tick, py - len / 2, px + len / 2, py - len / 2, px + len / 2, py - len / 2 + tick]);
  polyline([px + len / 2 - tick, py + len / 2, px + len / 2, py + len / 2, px + len / 2, py + len / 2 - tick]);
}

function drawPieces(c: CanvasRenderingContext2D) {
  const r = (PIECE - PIECE / 10) / 2;
  const bw = PIECE / 16;
  const sw = bw / 4;
  const fontSize = PIECE / 2;
  c.font = `${fontSize}px Chessman, "Microsoft YaHei UI", sans-serif`;
  c.textAlign = "left";
  c.textBaseline = "alphabetic";
  for (let row = 0; row < 10; row++) {
    const line = props.rows[row] ?? "";
    for (let col = 0; col < 9; col++) {
      const ch = line.charAt(col);
      const word = WORDS[ch];
      if (!word) continue;
      const x = POS + PIECE * viewX(col);
      const y = POS + PIECE * viewY(row);
      const color = ch >= "A" && ch <= "Z" ? RED : BLACK;
      c.fillStyle = "#ffffff";
      c.beginPath();
      c.arc(x, y, r, 0, Math.PI * 2);
      c.fill();
      c.strokeStyle = color;
      c.lineWidth = bw;
      c.beginPath();
      c.arc(x, y, r, 0, Math.PI * 2);
      c.stroke();
      c.lineWidth = sw;
      c.beginPath();
      c.arc(x, y, r - bw * 1.8, 0, Math.PI * 2);
      c.stroke();
      c.fillStyle = color;
      c.fillText(word, x - fontSize / 2, y + fontSize / 2 - fontSize / 5.5);
    }
  }
}

function drawTips(c: CanvasRenderingContext2D) {
  const list = props.tips ?? [];
  if (!list.length) return;
  const offY = PIECE / 12.5;
  const offX = PIECE / 4.5;
  const h = PIECE / 6.5;
  const tmpX1 = -PIECE / 4;
  const fontSize = PIECE / 3.6;
  for (const tip of list) {
    const x1 = POS + PIECE * viewX(tip.from.x);
    const y1 = POS + PIECE * viewY(tip.from.y);
    const x2 = POS + PIECE * viewX(tip.to.x);
    const y2 = POS + PIECE * viewY(tip.to.y);
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (len < 1) continue;
    const rad = Math.atan2(y1 - y2, x1 - x2);
    const tmpX2 = -len;
    const d = PIECE / 8 + len / 2;
    c.save();
    c.globalAlpha = 0.6;
    c.translate(x1, y1);
    c.rotate(rad);
    c.fillStyle = tip.rank === 1 ? TIP_FIRST : TIP_OTHER;
    c.beginPath();
    c.moveTo(tmpX1, -offY);
    c.lineTo(tmpX2 + offX, -offY);
    c.lineTo(tmpX2 + offX + h / 2, -offY - h);
    c.lineTo(tmpX2, 0);
    c.lineTo(tmpX2 + offX + h / 2, offY + h);
    c.lineTo(tmpX2 + offX, offY);
    c.lineTo(tmpX1, offY);
    c.closePath();
    c.fill();
    c.beginPath();
    c.arc(-d, 0, PIECE / 6, 0, Math.PI * 2);
    c.fill();
    c.restore();

    const nx = x1 - d * Math.cos(rad);
    const ny = y1 - d * Math.sin(rad);
    c.globalAlpha = 0.6;
    c.fillStyle = "#FFFFFF";
    c.font = `${fontSize}px "Microsoft YaHei UI", sans-serif`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(String(tip.rank), nx, ny);
    c.globalAlpha = 1;
    c.textAlign = "left";
    c.textBaseline = "alphabetic";
  }
}

function draw() {
  if (!ctx) return;
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr * viewScale, 0, 0, dpr * viewScale, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (boardImage?.complete && boardImage.naturalWidth > 0) {
    ctx.drawImage(boardImage, 0, 0, W, H);
  } else {
    ctx.fillStyle = "#f2dfb6";
    ctx.fillRect(0, 0, W, H);
  }
  drawBoardLines(ctx);
  drawCenterText(ctx);
  if (props.lastStep) {
    drawRemark(ctx, props.lastStep.from.x, props.lastStep.from.y, true);
    drawRemark(ctx, props.lastStep.to.x, props.lastStep.to.y, true);
  }
  if (props.selected) {
    drawRemark(ctx, props.selected.x, props.selected.y, false);
  }
  drawPieces(ctx);
  drawTips(ctx);
}

function onClick(e: MouseEvent) {
  const el = canvas.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const x = ((e.clientX - rect.left) * W) / rect.width;
  const y = ((e.clientY - rect.top) * H) / rect.height;
  const col = Math.floor((x - PADDING) / PIECE);
  const row = Math.floor((y - PADDING) / PIECE);
  if (col < 0 || col > 8 || row < 0 || row > 9) return;
  emit("cell-click", viewX(col), viewY(row));
}

onMounted(() => {
  const el = canvas.value;
  if (!el) return;
  ctx = el.getContext("2d");
  boardImage = new Image();
  boardImage.onload = () => draw();
  boardImage.src = "/assets/board.jpg";
  const face = new FontFace("Chessman", "url(/assets/chessman.ttf)");
  face
    .load()
    .then((loaded) => {
      document.fonts.add(loaded);
      draw();
    })
    .catch(() => undefined);
  draw();
  const col = el.closest<HTMLElement>(".board-col");
  ro = new ResizeObserver(() => fit());
  if (col) ro.observe(col);
  const chart = col?.querySelector<HTMLElement>(".score-chart");
  if (chart) ro.observe(chart);
  fit();
});

onBeforeUnmount(() => {
  ro?.disconnect();
  ro = null;
});

watch(() => [props.rows, props.selected, props.lastStep, props.flipped, props.tips], () => draw(), { deep: true });
</script>

<template>
  <canvas ref="canvas" class="board-canvas" @click="onClick" />
</template>

<style scoped>
.board-canvas {
  display: block;
  max-width: 100%;
  max-height: 100%;
  cursor: pointer;
  border-radius: 6px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
}
</style>
