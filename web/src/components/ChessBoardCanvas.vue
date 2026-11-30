<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { convertFileSrc } from "@tauri-apps/api/core";
import { resolveResource } from "@tauri-apps/api/path";
import { clearBoardBusy, noteBoardBusy } from "../services/boardAnimation";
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

// Piece character colors (Tiantian Xiangqi style)
const RED = "#a3261c";
const BLACK = "#17343a";
const PREV_MARK = "#c0392b";
const SELECT_MARK = "#2e86de";
const TIP_FIRST = "#8e44ad";
const TIP_OTHER = "#27ae60";
const LINE_COLOR = "#6f5a40";
const RIVER_COLOR = "#806a4d";

// Traditional glyphs, as in the reference style.
const WORDS: Record<string, string> = {
  r: "車", n: "馬", b: "象", a: "士", k: "將", c: "炮", p: "卒",
  R: "車", N: "馬", B: "相", A: "仕", K: "帥", C: "炮", P: "兵"
};

const FACE_FONT = '"KaiTi", "STKaiti", "楷体", "Kaiti SC", "SimSun", "宋体", "Microsoft YaHei", serif';

// 棋子按类型外置为程序目录下的 images/<side>_<type>.png；缺文件时回退到程序化绘制。
const PIECE_TYPES: Record<string, string> = {
  r: "chariot", n: "horse", b: "elephant", a: "advisor", k: "king", c: "cannon", p: "pawn"
};
const PIECE_NAMES = Object.values(PIECE_TYPES);
const PIECE_BOX = 1.25;
const pieceImgs = new Map<string, HTMLImageElement>();

function pieceKey(ch: string): string {
  const type = PIECE_TYPES[ch.toLowerCase()];
  if (!type) return "";
  const side = ch >= "A" && ch <= "Z" ? "red" : "black";
  return `${side}_${type}`;
}

async function loadPieces() {
  await Promise.all(
    (["red", "black"] as const).flatMap((side) =>
      PIECE_NAMES.map(async (type) => {
        const key = `${side}_${type}`;
        try {
          const path = await resolveResource(`images/${key}.png`);
          const img = new Image();
          await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error(key));
            img.src = convertFileSrc(path);
          });
          pieceImgs.set(key, img);
        } catch {
          // 资源缺失（如浏览器内调试）时保持程序化绘制
        }
      })
    )
  );
  draw();
}

const canvas = ref<HTMLCanvasElement | null>(null);
let ctx: CanvasRenderingContext2D | null = null;
let ro: ResizeObserver | null = null;
let viewScale = 1;

// —— 走棋动画 ——
// 由棋盘前后两帧差异推断出一次走子，再让棋子沿起点→终点滑动。
const MOVE_BASE_MS = 210;
const MOVE_CELL_MS = 26;
const MOVE_MAX_MS = 400;
const LIFT_RATIO = 0.11;
const SCALE_GAIN = 0.1;

interface MoveAnimation {
  from: CellPoint;
  to: CellPoint;
  ch: string;
  captured: string;
  start: number;
  duration: number;
}

let anim: MoveAnimation | null = null;
let rafId = 0;
// 上一帧已渲染的棋盘，用于和最新 rows 做差异比对。
let prevRows: string[] = props.rows.map((r) => r);

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function moveDuration(from: CellPoint, to: CellPoint): number {
  const dist = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
  return Math.min(MOVE_MAX_MS, MOVE_BASE_MS + dist * MOVE_CELL_MS);
}

// 对比上一帧棋盘：无变化 / 恰好一步走子 / 整盘跳变（新局、回放跳转等）。
type BoardDiff =
  | { kind: "move"; from: CellPoint; to: CellPoint; ch: string; captured: string }
  | { kind: "none" }
  | { kind: "bulk" };

function diffBoard(): BoardDiff {
  if (!prevRows.length || !props.rows.length) return { kind: "bulk" };
  const changes: { x: number; y: number; before: string; after: string }[] = [];
  for (let y = 0; y < 10; y++) {
    const before = prevRows[y] ?? "";
    const after = props.rows[y] ?? "";
    for (let x = 0; x < 9; x++) {
      const b = before.charAt(x) || " ";
      const a = after.charAt(x) || " ";
      if (b !== a) changes.push({ x, y, before: b, after: a });
    }
  }
  if (!changes.length) return { kind: "none" };
  if (changes.length !== 2) return { kind: "bulk" };
  // 恰好两格变化：起点清空、终点落子，才判定为一次走子。
  const fromChg = changes.find((c) => c.after === " " && c.before !== " ");
  const toChg = changes.find((c) => c.after !== " " && !!WORDS[c.after]);
  if (!fromChg || !toChg) return { kind: "bulk" };
  return {
    kind: "move",
    from: { x: fromChg.x, y: fromChg.y },
    to: { x: toChg.x, y: toChg.y },
    ch: toChg.after,
    captured: toChg.before
  };
}

function startMoveAnim(move: { from: CellPoint; to: CellPoint; ch: string; captured: string }) {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
  const duration = moveDuration(move.from, move.to);
  anim = {
    from: { ...move.from },
    to: { ...move.to },
    ch: move.ch,
    captured: move.captured,
    start: performance.now(),
    duration
  };
  // 让引擎着法排队等待本次动画播完，避免快速连续出着把画面截断。
  noteBoardBusy(duration);
  draw();
  rafId = requestAnimationFrame(tickAnim);
}

function tickAnim(now: number) {
  if (!anim) return;
  if (now - anim.start >= anim.duration) {
    anim = null;
    rafId = 0;
    clearBoardBusy();
    draw();
    return;
  }
  draw();
  rafId = requestAnimationFrame(tickAnim);
}

function stopAnim() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
  anim = null;
  clearBoardBusy();
}

// 棋盘或上一着变化时统一入口：区分无变化 / 走子 / 整盘跳变。
function syncBoard() {
  const diff = diffBoard();
  prevRows = props.rows.map((r) => r);
  if (diff.kind === "move") {
    if (prefersReducedMotion()) {
      stopAnim();
      draw();
    } else {
      startMoveAnim(diff);
    }
  } else if (diff.kind === "bulk") {
    // 新局、回放跳转等：停在最终局面上，取消可能残存的旧动画。
    stopAnim();
    draw();
  } else {
    // 无棋盘变化（仅上一着标记等更新）：保持现有动画继续绘制。
    draw();
  }
}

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
  const evalBar = col.querySelector<HTMLElement>(".eval-bar");
  const rect = col.getBoundingClientRect();
  const availW = col.clientWidth - (evalBar?.offsetWidth ?? 0);
  const availH =
    rect.height -
    (nav?.offsetHeight ?? 34) -
    (splitter?.offsetHeight ?? 0) -
    GAP * 2 -
    chartReserved(col);
  if (!(availW > 0) || !(availH > 0)) return;
  const scale = Math.min(availW / W, availH / H, MAX_SCALE);
  if (!(scale > 0)) return;
  viewScale = scale;
  const cssW = W * scale;
  const cssH = H * scale;
  el.style.width = `${cssW}px`;
  el.style.height = `${cssH}px`;
  area.style.flex = "1 1 auto";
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

// 木质棋盘底色：暖色渐变 + 细木纹 + 外框。
function drawWood(c: CanvasRenderingContext2D) {
  const base = c.createLinearGradient(0, 0, W, H);
  base.addColorStop(0, "#f7e2b4");
  base.addColorStop(0.45, "#f0d5a0");
  base.addColorStop(1, "#e3bd82");
  c.fillStyle = base;
  c.fillRect(0, 0, W, H);

  const glow = c.createRadialGradient(W * 0.42, H * 0.35, 8, W * 0.42, H * 0.35, H * 0.8);
  glow.addColorStop(0, "rgba(255,250,235,0.38)");
  glow.addColorStop(1, "rgba(255,250,235,0)");
  c.fillStyle = glow;
  c.fillRect(0, 0, W, H);

  let seed = 987654321;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  c.save();
  c.lineCap = "round";
  for (let i = 0; i < 110; i++) {
    const y0 = rnd() * H;
    const amp = 1.5 + rnd() * 5;
    const f1 = 0.004 + rnd() * 0.01;
    const f2 = 0.02 + rnd() * 0.03;
    const ph = rnd() * Math.PI * 2;
    const alpha = 0.018 + rnd() * 0.045;
    c.beginPath();
    for (let x = -20; x <= W + 20; x += 9) {
      const yy = y0 + Math.sin(x * f1 + ph) * amp + Math.sin(x * f2 + ph * 1.7) * amp * 0.35;
      if (x === -20) c.moveTo(x, yy);
      else c.lineTo(x, yy);
    }
    c.strokeStyle = `rgba(143,98,49,${alpha})`;
    c.lineWidth = 0.5 + rnd() * 1.4;
    c.stroke();
  }
  c.restore();

  const fw = 10;
  const frame = c.createLinearGradient(0, 0, W, H);
  frame.addColorStop(0, "#d8ad6c");
  frame.addColorStop(0.5, "#b17f3e");
  frame.addColorStop(1, "#825527");
  c.fillStyle = frame;
  c.fillRect(0, 0, W, fw);
  c.fillRect(0, H - fw, W, fw);
  c.fillRect(0, 0, fw, H);
  c.fillRect(W - fw, 0, fw, H);
  c.strokeStyle = "rgba(255,238,200,0.7)";
  c.lineWidth = 1.4;
  c.strokeRect(fw + 0.7, fw + 0.7, W - 2 * fw - 1.4, H - 2 * fw - 1.4);
  c.strokeStyle = "rgba(92,56,22,0.35)";
  c.lineWidth = 1;
  c.strokeRect(fw + 2.2, fw + 2.2, W - 2 * fw - 4.4, H - 2 * fw - 4.4);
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
  c.save();
  c.strokeStyle = LINE_COLOR;
  c.globalAlpha = 0.8;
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
  c.restore();
}

function drawCenterText(c: CanvasRenderingContext2D) {
  const size = PIECE * 0.62;
  c.save();
  c.font = `${size}px ${FACE_FONT}`;
  c.fillStyle = RIVER_COLOR;
  c.globalAlpha = 0.92;
  c.textAlign = "center";
  c.textBaseline = "middle";
  const cy = POS + 4.5 * PIECE;
  c.fillText("楚", POS + PIECE * 2, cy);
  c.fillText("河", POS + PIECE * 3, cy);
  c.fillText("漢", POS + PIECE * 5, cy);
  c.fillText("界", POS + PIECE * 6, cy);
  c.restore();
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

function drawPiece(c: CanvasRenderingContext2D, x: number, y: number, isRed: boolean, word: string, key: string) {
  const img = pieceImgs.get(key);
  if (img) {
    const box = PIECE * PIECE_BOX;
    c.drawImage(img, x - box / 2, y - box / 2, box, box);
    return;
  }

  const r = PIECE * 0.455;

  // Soft drop shadow toward bottom-right.
  c.save();
  c.translate(x + PIECE * 0.04, y + PIECE * 0.06);
  c.scale(1, 0.92);
  const shadow = c.createRadialGradient(0, 0, r * 0.5, 0, 0, r * 1.18);
  shadow.addColorStop(0, "rgba(60,35,15,0.42)");
  shadow.addColorStop(0.7, "rgba(60,35,15,0.26)");
  shadow.addColorStop(1, "rgba(60,35,15,0)");
  c.fillStyle = shadow;
  c.beginPath();
  c.arc(0, 0, r * 1.18, 0, Math.PI * 2);
  c.fill();
  c.restore();

  // Raised golden rim.
  const rim = c.createLinearGradient(x - r, y - r, x + r, y + r);
  rim.addColorStop(0, "#ffe9b8");
  rim.addColorStop(0.35, "#e8bf7a");
  rim.addColorStop(0.7, "#c68f45");
  rim.addColorStop(1, "#9a6328");
  c.fillStyle = rim;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();

  // Wooden face with a soft radial highlight.
  const face = c.createRadialGradient(x - r * 0.28, y - r * 0.32, r * 0.08, x, y, r * 0.9);
  face.addColorStop(0, "#fffaf0");
  face.addColorStop(0.55, "#f7e6c4");
  face.addColorStop(1, "#ebd09b");
  c.fillStyle = face;
  c.beginPath();
  c.arc(x, y, r * 0.87, 0, Math.PI * 2);
  c.fill();

  c.strokeStyle = "rgba(146,99,44,0.45)";
  c.lineWidth = 1;
  c.beginPath();
  c.arc(x, y, r * 0.87, 0, Math.PI * 2);
  c.stroke();

  c.save();
  c.strokeStyle = "rgba(255,255,255,0.65)";
  c.lineWidth = 1.6;
  c.beginPath();
  c.arc(x, y, r * 0.94, Math.PI * 1.08, Math.PI * 1.72);
  c.stroke();
  c.restore();

  const fs = r * 1.18;
  c.save();
  c.font = `bold ${fs}px ${FACE_FONT}`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillStyle = isRed ? RED : BLACK;
  c.fillText(word, x, y + fs * 0.03);
  c.restore();
}

function drawPieces(c: CanvasRenderingContext2D) {
  for (let row = 0; row < 10; row++) {
    const line = props.rows[row] ?? "";
    for (let col = 0; col < 9; col++) {
      const ch = line.charAt(col);
      const word = WORDS[ch];
      if (!word) continue;
      // 动画期间终点格由移动中的棋子负责绘制，跳过静止绘制避免重影。
      if (anim && col === anim.to.x && row === anim.to.y) continue;
      drawPiece(c, POS + PIECE * viewX(col), POS + PIECE * viewY(row), ch >= "A" && ch <= "Z", word, pieceKey(ch));
    }
  }
  if (!anim) return;

  const t = Math.min(1, Math.max(0, (performance.now() - anim.start) / anim.duration));

  // 被吃棋子：随走子接近被轻推开，同步缩小并淡出。
  if (anim.captured !== " " && WORDS[anim.captured]) {
    const fadeStart = 0.12;
    const fadeEnd = 0.66;
    const k = Math.max(0, Math.min(1, (t - fadeStart) / (fadeEnd - fadeStart)));
    const alpha = 1 - k;
    if (alpha > 0.02) {
      const cx = POS + PIECE * viewX(anim.to.x);
      const cy = POS + PIECE * viewY(anim.to.y);
      const dx = viewX(anim.to.x) - viewX(anim.from.x);
      const dy = viewY(anim.to.y) - viewY(anim.from.y);
      const len = Math.hypot(dx, dy) || 1;
      const push = PIECE * 0.14 * k;
      const ox = (dx / len) * push;
      const oy = (dy / len) * push;
      const shrink = 1 - 0.1 * k;
      c.save();
      c.globalAlpha = alpha;
      c.translate(cx + ox, cy + oy);
      c.scale(shrink, shrink);
      c.translate(-cx, -cy);
      drawPiece(c, cx, cy, anim.captured >= "A" && anim.captured <= "Z", WORDS[anim.captured], pieceKey(anim.captured));
      c.restore();
    }
  }

  // 走子：缓入缓出地滑动，中段提子抬起并放大，靠近落点自然回落，
  // 形成"提起—平滑—落下"的连贯手感。
  const p = easeInOutCubic(t);
  const vx = anim.from.x + (anim.to.x - anim.from.x) * p;
  const vy = anim.from.y + (anim.to.y - anim.from.y) * p;
  const px = POS + PIECE * viewX(vx);
  const py = POS + PIECE * viewY(vy);
  const arc = Math.sin(Math.PI * t);
  const lift = arc * PIECE * LIFT_RATIO;
  const scale = 1 + arc * SCALE_GAIN;
  c.save();
  c.translate(px, py - lift);
  c.scale(scale, scale);
  c.translate(-px, -py);
  drawPiece(c, px, py, anim.ch >= "A" && anim.ch <= "Z", WORDS[anim.ch], pieceKey(anim.ch));
  c.restore();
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
  drawWood(ctx);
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
  prevRows = props.rows.map((r) => r);
  draw();
  const col = el.closest<HTMLElement>(".board-col");
  ro = new ResizeObserver(() => fit());
  if (col) ro.observe(col);
  const chart = col?.querySelector<HTMLElement>(".score-chart");
  if (chart) ro.observe(chart);
  fit();
  void loadPieces();
});

onBeforeUnmount(() => {
  ro?.disconnect();
  ro = null;
  stopAnim();
});

// 棋盘或上一着变化先做走子检测（可能启动动画），其余状态变化只触发重绘。
watch(
  () => [props.rows, props.lastStep],
  () => syncBoard(),
  { deep: true }
);
watch(
  () => [props.selected, props.flipped, props.tips],
  () => draw(),
  { deep: true }
);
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
  box-shadow: var(--board-shadow);
}
</style>
