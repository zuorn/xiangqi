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
  /** 走子动画开关（设置页「棋盘与棋子」里控制），关闭时直接跳到目标格 */
  animate?: boolean;
  /** 自定义棋盘皮肤底图（绝对路径 / data URL）；空串用程序化木纹棋盘 */
  boardSkin?: string;
}>();

const emit = defineEmits<{
  (e: "cellClick", x: number, y: number): void;
  (e: "contextMenu", x: number, y: number): void;
}>();

const PIECE = 72;const PADDING = PIECE / 6;
const POS = PADDING + PIECE / 2;
const W = 2 * PADDING + PIECE * 9;
const H = 2 * PADDING + PIECE * 10;

// Piece character colors (Tiantian Xiangqi style)
const RED = "#a3261c";
const BLACK = "#17343a";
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
        const img = new Image();
        const loadFrom = (src: string) =>
          new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error(src));
            img.src = src;
          });
        try {
          const path = await resolveResource(`images/${key}.png`);
          await loadFrom(convertFileSrc(path));
          pieceImgs.set(key, img);
        } catch {
          // 浏览器调试回退到 vite publicDir（仓库 resources/）提供的 /images/<key>.png
          try {
            await loadFrom(`/images/${key}.png`);
            pieceImgs.set(key, img);
          } catch {
            // 资源缺失时保持程序化绘制
          }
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
// 手感对准参考视频：固定约 0.2s，位移走“慢—快—慢”，只做平移不做抬起/缩放，
// 走子棋子带自身投影、始终压在最上层，被吃棋子留到落子瞬间才消失。
const MOVE_MS = 210;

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

// 标记动画的时间基准：落子完成时刻（涟漪起点）、选中时刻（弹起起点）。
let markerEpoch = 0;
let selEpoch = 0;

// 吃子特效：落点闪白 + 金色“吃”印章 + 放射金光，约 0.56s。
const EAT_MS = 470;
let captureFx: { x: number; y: number; start: number } | null = null;
let pendingCapture: { x: number; y: number } | null = null;

let reduceCache: boolean | null = null;
function prefersReducedMotion(): boolean {
  if (reduceCache === null) {
    reduceCache =
      typeof window !== "undefined" &&
      !!window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  return reduceCache;
}

// 与参考站点一致的缓动：起步快、收尾缓。
function easeOutQuad(t: number): number {
  return t * (2 - t);
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

// 走子位移：参考视频里“抬脚慢—中段快—收尾缓”的节奏，用 easeInOutCubic。
function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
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
  anim = {
    from: { ...move.from },
    to: { ...move.to },
    ch: move.ch,
    captured: move.captured,
    start: performance.now(),
    duration: MOVE_MS
  };
  // 让引擎着法排队等待本次动画播完，避免快速连续出着把画面截断。
  noteBoardBusy(MOVE_MS);
  captureFx = null;
  pendingCapture =
    move.captured !== " " && WORDS[move.captured] ? { x: move.to.x, y: move.to.y } : null;
  draw();
  rafId = requestAnimationFrame(frame);
}

// 走子动画结束后，落点光晕/选中标记仍需持续动画（柔光起伏、星点呼吸）。
function hasAnimatedMarkers(): boolean {
  if (prefersReducedMotion()) return false;
  if (captureFx && performance.now() - captureFx.start < EAT_MS) return true;
  return !!props.lastStep || !!props.selected;
}

function requestFrame() {
  if (rafId) return;
  rafId = requestAnimationFrame(frame);
}

// 单一帧循环：同时驱动走子动画与落点/选中标记，空闲时自动停止。
let lastMarkerDraw = 0;
function frame(now: number) {
  rafId = 0;
  if (anim && now - anim.start >= anim.duration) {
    anim = null;
    clearBoardBusy();
    // 棋子落定，从这里开始播放落点光晕的“亮起—收拢”。
    markerEpoch = now;
    if (pendingCapture) {
      captureFx = { ...pendingCapture, start: now };
      pendingCapture = null;
    }
  }
  // 只有标记在缓慢呼吸时，把重绘节流到约 30fps，省掉无意义的满帧重绘。
  if (!anim && now - lastMarkerDraw < 28) {
    rafId = requestAnimationFrame(frame);
    return;
  }
  lastMarkerDraw = now;
  draw();
  if (anim || hasAnimatedMarkers()) rafId = requestAnimationFrame(frame);
}

function stopAnim() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
  anim = null;
  pendingCapture = null;
  captureFx = null;
  clearBoardBusy();
}

// 棋盘或上一着变化时统一入口：区分无变化 / 走子 / 整盘跳变。
function syncBoard() {
  const diff = diffBoard();
  prevRows = props.rows.map((r) => r);
  if (diff.kind === "move") {
    if (prefersReducedMotion() || props.animate === false) {
      stopAnim();
      markerEpoch = props.lastStep ? performance.now() : 0;
      draw();
      if (hasAnimatedMarkers()) requestFrame();
    } else {
      startMoveAnim(diff);
    }
  } else if (diff.kind === "bulk") {
    // 新局、回放跳转等：停在最终局面上，取消可能残存的旧动画。
    stopAnim();
    markerEpoch = props.lastStep && !prefersReducedMotion() ? performance.now() : 0;
    draw();
    if (hasAnimatedMarkers()) requestFrame();
  } else {
    // 无棋盘变化（仅上一着标记等更新）：保持现有动画继续绘制。
    draw();
    if (hasAnimatedMarkers()) requestFrame();
  }
}

const MAX_SCALE = 2;

// 棋盘坐标 → 屏幕坐标：翻转时左右、上下同时镜像（棋子和标记保持正向）。
function viewX(x: number): number {
  return props.flipped ? 8 - x : x;
}

function viewY(y: number): number {
  return props.flipped ? 9 - y : y;
}

function fit() {
  const el = canvas.value;
  const area = el?.closest<HTMLElement>(".board-area");
  const col = area?.closest<HTMLElement>(".board-col");
  if (!el || !area || !col) return;
  const nav = col.querySelector<HTMLElement>(".nav-bar");
  const evalBar = col.querySelector<HTMLElement>(".eval-bar");
  const chart = col.querySelector<HTMLElement>(".score-chart");
  // 宽度取棋盘列的实际宽度；高度不能再量棋盘区（它现在的高度就等于棋盘自身高度，
  // 会形成循环），改为从棋盘列总高度倒推：列高 - 导航条 - 列间距 - 局势图最小高度。
  const style = getComputedStyle(area);
  const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
  const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  // 自动侧栏模式下，棋盘列宽 = 棋盘块宽，若直接拿列宽当上限，棋盘会永远长不大。
  // 这时改用 App 写在 .game-body 上的 --board-avail-w（面板收到最窄时的可用宽度）。
  const body = col.closest<HTMLElement>(".game-body");
  const autoSide = body?.classList.contains("side-auto") ?? false;
  const capW = autoSide
    ? parseFloat(getComputedStyle(body!).getPropertyValue("--board-avail-w")) ||
      area.clientWidth - padX
    : area.clientWidth - padX;
  const availW = capW - (evalBar?.offsetWidth ?? 0);
  const colGap = parseFloat(getComputedStyle(col).rowGap) || 0;
  const chartMin = (chart && parseFloat(getComputedStyle(chart).minHeight)) || 110;
  const budgetH = col.clientHeight - (nav?.offsetHeight ?? 34) - colGap - chartMin - padY;
  // 窗口矮到连局势图最小高度都放不下时，退回“只扣导航条”的口径，
  // 让棋盘继续按剩余空间缩小，而不是停在旧尺寸把下面顶出可视区。
  const availH =
    budgetH > 0 ? budgetH : Math.max(0, col.clientHeight - (nav?.offsetHeight ?? 34) - padY);
  if (!(availW > 0) || !(availH > 0)) return;
  const scale = Math.min(availW / W, availH / H, MAX_SCALE);
  if (!(scale > 0)) return;
  viewScale = scale;
  const cssW = W * scale;
  const cssH = H * scale;
  el.style.width = `${cssW}px`;
  el.style.height = `${cssH}px`;
  // 棋盘实际尺寸同步给 CSS 变量：评估条取 --board-h 定高；
  // 导航条横跨“评估条 + 棋盘”两列，宽度自然等于两者之和。
  col.style.setProperty("--board-w", `${cssW}px`);
  col.style.setProperty("--board-h", `${cssH}px`);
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

// —— 落点 / 选中 标记动画 ——
// 参考站点：刚走的棋子在落点外罩一圈柔白“光晕”，起点留一颗小星；
// 选中则是弹簧放大 + 轻抬 + 冷色光晕。
const HALO_WHITE = "255, 251, 240";
const HALO_BLUE_LIGHT = "168, 208, 255";
const SEL_SCALE = 1.06;
const SEL_KEYS: Array<[number, number]> = [
  [0, 1],
  [70, 1.075],
  [140, 0.996],
  [220, 1.066],
  [300, SEL_SCALE]
];

// 选中后 300ms 的弹簧曲线：放大—回压—微过冲—稳定。
function springScale(age: number): number {
  const last = SEL_KEYS[SEL_KEYS.length - 1];
  if (age >= last[0]) return last[1];
  for (let i = 1; i < SEL_KEYS.length; i++) {
    const [t0, v0] = SEL_KEYS[i - 1];
    const [t1, v1] = SEL_KEYS[i];
    if (age <= t1) {
      const k = (age - t0) / (t1 - t0);
      const e = k * k * (3 - 2 * k);
      return v0 + (v1 - v0) * e;
    }
  }
  return last[1];
}

function selectionVisual(now: number, reduce: boolean) {
  if (reduce) return { scale: 1, lift: 0, pulse: 1 };
  const age = selEpoch ? now - selEpoch : 100000;
  const scale = springScale(age);
  const lift = Math.max(0, Math.min(1, (scale - 1) / (SEL_SCALE - 1))) * PIECE * 0.06;
  const pulse = 0.82 + 0.18 * Math.sin((now / 1000) * ((Math.PI * 2) / 2.6));
  return { scale, lift, pulse };
}

// 柔光光环：内缘藏在棋子下，外缘自然淡出，形成截图里那种“绒边”光晕。
function drawSoftHalo(
  c: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  color: string,
  alpha: number,
  scale = 1
) {
  const inner = PIECE * 0.445 * scale;
  const outer = PIECE * 0.63 * scale;
  const g = c.createRadialGradient(cx, cy, inner, cx, cy, outer);
  g.addColorStop(0, `rgba(${color}, 0)`);
  g.addColorStop(0.22, `rgba(${color}, ${0.5 * alpha})`);
  g.addColorStop(0.48, `rgba(${color}, ${0.92 * alpha})`);
  g.addColorStop(0.72, `rgba(${color}, ${0.42 * alpha})`);
  g.addColorStop(1, `rgba(${color}, 0)`);
  c.fillStyle = g;
  c.beginPath();
  c.arc(cx, cy, outer, 0, Math.PI * 2);
  c.fill();
}

// 两团柔光沿环缓慢移动：让光晕边缘像截图一样轻微起伏，也提供持续的动画感。
function drawHaloSheen(
  c: CanvasRenderingContext2D,
  now: number,
  cx: number,
  cy: number,
  color: string,
  alpha: number,
  periodMs: number,
  scale = 1
) {
  const phase = (now / periodMs) * Math.PI * 2;
  const ring = PIECE * 0.545 * scale;
  const r = PIECE * 0.1 * scale;
  for (let i = 0; i < 2; i++) {
    const a = phase + i * Math.PI;
    const bx = cx + Math.cos(a) * ring;
    const by = cy + Math.sin(a) * ring;
    const g = c.createRadialGradient(bx, by, 0, bx, by, r);
    g.addColorStop(0, `rgba(${color}, ${0.45 * alpha})`);
    g.addColorStop(0.5, `rgba(${color}, ${0.2 * alpha})`);
    g.addColorStop(1, `rgba(${color}, 0)`);
    c.fillStyle = g;
    c.beginPath();
    c.arc(bx, by, r, 0, Math.PI * 2);
    c.fill();
  }
}

// 起点：细白环 + 四角星（对应截图右侧那颗小星）。
function drawOriginSpark(c: CanvasRenderingContext2D, p: CellPoint, now: number, reduce: boolean) {
  const cx = POS + PIECE * viewX(p.x);
  const cy = POS + PIECE * viewY(p.y);
  const twinkle = reduce ? 1 : 0.9 + 0.1 * Math.sin((now / 1000) * ((Math.PI * 2) / 1.5));

  c.strokeStyle = `rgba(${HALO_WHITE}, 0.45)`;
  c.lineWidth = PIECE / 52;
  c.beginPath();
  c.arc(cx, cy, PIECE * 0.42, 0, Math.PI * 2);
  c.stroke();

  c.save();
  c.translate(cx, cy);
  c.scale(twinkle, twinkle);

  const dot = c.createRadialGradient(0, 0, 0, 0, 0, PIECE * 0.075);
  dot.addColorStop(0, `rgba(${HALO_WHITE}, 0.9)`);
  dot.addColorStop(0.45, `rgba(${HALO_WHITE}, 0.28)`);
  dot.addColorStop(1, `rgba(${HALO_WHITE}, 0)`);
  c.fillStyle = dot;
  c.beginPath();
  c.arc(0, 0, PIECE * 0.075, 0, Math.PI * 2);
  c.fill();

  const s = PIECE * 0.088;
  const w = s * 0.22;
  c.shadowColor = `rgba(${HALO_WHITE}, 0.7)`;
  c.shadowBlur = PIECE * 0.06;
  c.fillStyle = `rgba(${HALO_WHITE}, 1)`;
  c.beginPath();
  c.moveTo(0, -s);
  c.lineTo(w, -w);
  c.lineTo(s, 0);
  c.lineTo(w, w);
  c.lineTo(0, s);
  c.lineTo(-w, w);
  c.lineTo(-s, 0);
  c.lineTo(-w, -w);
  c.closePath();
  c.fill();
  c.restore();
}

// 落点标记：柔白光晕 + 起点小星。落子瞬间光晕略大略亮，随后收拢安定。
function drawLastMoveMarker(c: CanvasRenderingContext2D, now: number, reduce: boolean) {
  const step = props.lastStep;
  if (!step) return;
  const cx = POS + PIECE * viewX(step.to.x);
  const cy = POS + PIECE * viewY(step.to.y);

  let settle = 1;
  let boost = 1;
  if (!reduce && markerEpoch) {
    const age = now - markerEpoch;
    if (age >= 0 && age < 340) {
      const k = age / 340;
      const e = 1 - Math.pow(1 - k, 3);
      settle = 1.07 - 0.07 * e;
      boost = 1 + 0.3 * (1 - e);
    }
  }

  const pulse = reduce ? 1 : 0.9 + 0.1 * Math.sin((now / 1000) * ((Math.PI * 2) / 2.4));
  drawSoftHalo(c, cx, cy, HALO_WHITE, Math.min(1, 0.9 * pulse * boost), settle);
  if (!reduce) drawHaloSheen(c, now, cx, cy, HALO_WHITE, Math.min(1, 0.8 * boost), 4200, settle);

  drawOriginSpark(c, step.from, now, reduce);
}

// 选中标记：冷色柔光 + 弹簧抬起（光环随棋子一起放大、上浮）。
function drawSelectionHalo(
  c: CanvasRenderingContext2D,
  now: number,
  vis: { scale: number; lift: number; pulse: number },
  reduce: boolean
) {
  const selected = props.selected;
  if (!selected) return;
  const cx = POS + PIECE * viewX(selected.x);
  const cy = POS + PIECE * viewY(selected.y) - vis.lift;
  drawSoftHalo(c, cx, cy, HALO_BLUE_LIGHT, 0.52 * vis.pulse, vis.scale);
  if (!reduce) drawHaloSheen(c, now, cx, cy, HALO_BLUE_LIGHT, 0.45, 5600, vis.scale);
}
// 棋盘底纹（木纹、格线、河界字）缓存到离屏画布，动画帧只需贴图，
// 避免每帧重绘上百条木纹曲线。
let bgCanvas: HTMLCanvasElement | null = null;
let bgStamp = "";

// 自定义棋盘皮肤底图：加载失败或未配置时回退到程序化木纹棋盘。
let boardSkinImg: HTMLImageElement | null = null;
let boardSkinSrc = "";

function loadBoardSkin(src: string) {
  if (!src) {
    boardSkinImg = null;
    boardSkinSrc = "";
    invalidateBackground();
    return;
  }
  const img = new Image();
  img.onload = () => {
    boardSkinImg = img;
    boardSkinSrc = src;
    invalidateBackground();
  };
  img.onerror = () => {
    boardSkinImg = null;
    boardSkinSrc = "";
    invalidateBackground();
  };
  img.src = src;
}

/** 启动时把存储的本地路径解析成可加载 URL（Tauri asset 协议）。 */
async function resolveBoardSkin(stored: string): Promise<string> {
  if (!stored) return "";
  if (stored.startsWith("data:") || stored.startsWith("http") || stored.startsWith("asset:")) {
    return stored;
  }
  try {
    const { exists } = await import("@tauri-apps/plugin-fs");
    if (await exists(stored)) return convertFileSrc(stored);
  } catch {
    /* 非 Tauri 环境忽略 */
  }
  return "";
}

function invalidateBackground() {
  bgStamp = "";
  draw();
}

function ensureBackground(): HTMLCanvasElement | null {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const w = Math.round(W * dpr);
  const h = Math.round(H * dpr);
  const stamp = `${w}x${h}|${boardSkinSrc}`;
  if (!bgCanvas) bgCanvas = document.createElement("canvas");
  if (bgCanvas.width !== w) bgCanvas.width = w;
  if (bgCanvas.height !== h) bgCanvas.height = h;
  if (bgStamp === stamp) return bgCanvas;
  const bctx = bgCanvas.getContext("2d");
  if (!bctx) return null;
  bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  bctx.clearRect(0, 0, W, H);
  if (boardSkinImg) {
    // 用户自选棋盘图按 cover 方式铺满整盘；格线与河界字仍叠加在上面。
    const iw = boardSkinImg.naturalWidth;
    const ih = boardSkinImg.naturalHeight;
    if (iw > 0 && ih > 0) {
      const scale = Math.max(W / iw, H / ih);
      const dw = iw * scale;
      const dh = ih * scale;
      bctx.drawImage(boardSkinImg, (W - dw) / 2, (H - dh) / 2, dw, dh);
    }
  } else {
    drawWood(bctx);
  }
  drawBoardLines(bctx);
  drawCenterText(bctx);
  bgStamp = stamp;
  return bgCanvas;
}

// 吃子特效：白闪 → 金环 → 墨底 → 放射金光 → 金色“吃”印章，叠在落点之上。
function drawCaptureBurst(c: CanvasRenderingContext2D, now: number, reduce: boolean) {
  if (!captureFx || reduce) return;
  const age = now - captureFx.start;
  if (age < 0) return;
  if (age >= EAT_MS) {
    captureFx = null;
    return;
  }
  const cx = POS + PIECE * viewX(captureFx.x);
  const cy = POS + PIECE * viewY(captureFx.y);

  // 1) 落点白闪：短促的白金爆闪 + 外扩细环，先把“力度”打出来。
  if (age < 140) {
    const f = age / 140;
    const r = PIECE * (0.32 + 0.46 * easeOutCubic(f));
    const g = c.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, `rgba(255, 252, 240, ${0.9 * (1 - f * f)})`);
    g.addColorStop(0.42, `rgba(255, 228, 158, ${0.52 * (1 - f)})`);
    g.addColorStop(1, "rgba(255, 208, 120, 0)");
    c.fillStyle = g;
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    c.fill();
  }

  // 2) 金环：落点向外扩一圈金线，像石头落水的余波，比白闪留得更久一点。
  if (age > 20 && age < 420) {
    const f = (age - 20) / 400;
    const ringR = PIECE * (0.44 + 0.56 * easeOutCubic(f));
    c.strokeStyle = `rgba(255, 222, 140, ${0.62 * Math.pow(1 - f, 2)})`;
    c.lineWidth = PIECE * (0.075 * (1 - 0.55 * f));
    c.beginPath();
    c.arc(cx, cy, ringR, 0, Math.PI * 2);
    c.stroke();
  }

  // 3) 墨底：印章背后压一层会收缩的淡墨晕。木盘底色偏亮，没有这层“吃”字会飘。
  if (age > 10 && age < 460) {
    const f = (age - 10) / 450;
    const r = PIECE * (0.86 - 0.16 * easeOutCubic(f));
    const a = 0.56 * Math.pow(1 - f, 1.5);
    const g = c.createRadialGradient(cx, cy - PIECE * 0.1, PIECE * 0.1, cx, cy, r);
    g.addColorStop(0, `rgba(44, 26, 8, ${a})`);
    g.addColorStop(0.62, `rgba(52, 31, 10, ${a * 0.55})`);
    g.addColorStop(1, "rgba(52, 31, 10, 0)");
    c.fillStyle = g;
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    c.fill();
  }

  // 4) 放射金光：一圈光齿从墨底后面探出来，慢慢长开、同时淡出。
  if (age > 50 && age < 400) {
    const f = (age - 50) / 350;
    const a = 0.5 * (1 - f);
    const len = PIECE * (0.46 + 0.5 * easeOutCubic(f));
    c.save();
    c.translate(cx, cy);
    c.rotate(-0.4 + 0.28 * f);
    c.fillStyle = `rgba(255, 206, 112, ${a})`;
    for (let i = 0; i < 8; i += 1) {
      c.rotate((Math.PI * 2) / 8);
      const w = PIECE * 0.05;
      c.beginPath();
      c.moveTo(PIECE * 0.32, -w);
      c.lineTo(len, 0);
      c.lineTo(PIECE * 0.32, w);
      c.closePath();
      c.fill();
    }
    c.restore();
  }

  // 5) 金色“吃”字印章：弹出→回弹定格→末尾淡出。
  //    三遍描边（深棕外框 → 金边加粗 → 渐变填充）做出“刻章”的厚度。
  if (age > 30) {
    const t = (age - 30) / (EAT_MS - 30);
    let sc: number;
    if (t < 0.28) sc = 0.5 + 0.56 * easeOutCubic(t / 0.28);
    else if (t < 0.46) sc = 1.06 - 0.06 * easeOutCubic((t - 0.28) / 0.18);
    else sc = 1;
    const fade = t < 0.54 ? Math.min(1, t / 0.07) : 1 - (t - 0.54) / 0.46;

    const fontPx = PIECE * 1.05;
    c.save();
    c.globalAlpha = Math.max(0, Math.min(1, fade));
    c.translate(cx, cy - PIECE * 0.22 * sc);
    c.scale(sc, sc);
    c.font = `bold ${fontPx}px ${FACE_FONT}`;
    c.textAlign = "center";
    c.textBaseline = "middle";

    c.lineWidth = fontPx * 0.16;
    c.strokeStyle = "rgba(74, 36, 2, 0.82)";
    c.strokeText("吃", 0, 0);

    c.lineWidth = fontPx * 0.07;
    c.strokeStyle = "#F4B237";
    c.strokeText("吃", 0, 0);

    // 金色渐变主体 + 外发光
    const grad = c.createLinearGradient(0, -fontPx * 0.5, 0, fontPx * 0.55);
    grad.addColorStop(0, "#FFF8DE");
    grad.addColorStop(0.42, "#FFD35C");
    grad.addColorStop(1, "#DE8608");
    c.shadowColor = "rgba(255, 184, 56, 0.85)";
    c.shadowBlur = PIECE * 0.14;
    c.fillStyle = grad;
    c.fillText("吃", 0, 0);
    c.restore();
  }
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

function drawPieces(
  c: CanvasRenderingContext2D,
  now: number,
  sel: { scale: number; lift: number } | null
) {
  let selectedCh = "";
  for (let row = 0; row < 10; row++) {
    const line = props.rows[row] ?? "";
    for (let col = 0; col < 9; col++) {
      const ch = line.charAt(col);
      const word = WORDS[ch];
      if (!word) continue;
      // 动画期间终点格由移动中的棋子负责绘制，跳过静止绘制避免重影。
      if (anim && col === anim.to.x && row === anim.to.y) continue;
      // 选中的棋子留到最后单独绘制，便于做弹起缩放。
      if (sel && props.selected && col === props.selected.x && row === props.selected.y) {
        selectedCh = ch;
        continue;
      }
      drawPiece(c, POS + PIECE * viewX(col), POS + PIECE * viewY(row), ch >= "A" && ch <= "Z", word, pieceKey(ch));
    }
  }

  if (anim) {
    const t = Math.min(1, Math.max(0, (now - anim.start) / anim.duration));

    // 被吃棋子：原位保留，走子临近落点时淡出，落子瞬间恰好"吃掉"。
    if (anim.captured !== " " && WORDS[anim.captured]) {
      const fadeStart = 0.7;
      const k = Math.max(0, Math.min(1, (t - fadeStart) / (1 - fadeStart)));
      const alpha = 1 - easeOutQuad(k);
      if (alpha > 0.02) {
        c.save();
        c.globalAlpha = alpha;
        drawPiece(c, POS + PIECE * viewX(anim.to.x), POS + PIECE * viewY(anim.to.y), anim.captured >= "A" && anim.captured <= "Z", WORDS[anim.captured], pieceKey(anim.captured));
        c.restore();
      }
    }

    // 走子：纯平移（慢—快—慢），不做抬起/缩放，最后绘制保证压在最上层。
    const p = easeInOutCubic(t);
    const px = POS + PIECE * (viewX(anim.from.x) + (viewX(anim.to.x) - viewX(anim.from.x)) * p);
    const py = POS + PIECE * (viewY(anim.from.y) + (viewY(anim.to.y) - viewY(anim.from.y)) * p);
    drawPiece(c, px, py, anim.ch >= "A" && anim.ch <= "Z", WORDS[anim.ch], pieceKey(anim.ch));
  }

  // 选中棋子：弹簧放大 + 轻微抬起，绘制在最上层。
  if (sel && selectedCh && props.selected) {
    const cx = POS + PIECE * viewX(props.selected.x);
    const cy = POS + PIECE * viewY(props.selected.y) - sel.lift;
    // 抬起时原位留一圈接触阴影，抬升才有重量。
    if (sel.lift > 0.5) {
      const k = Math.min(1, sel.lift / (PIECE * 0.06));
      const sy = POS + PIECE * viewY(props.selected.y) + PIECE * 0.03;
      const r = PIECE * (0.33 + 0.07 * k);
      const g = c.createRadialGradient(cx, sy, PIECE * 0.08, cx, sy, r);
      g.addColorStop(0, `rgba(26, 14, 4, ${0.24 * k})`);
      g.addColorStop(0.68, `rgba(26, 14, 4, ${0.1 * k})`);
      g.addColorStop(1, "rgba(26, 14, 4, 0)");
      c.fillStyle = g;
      c.beginPath();
      c.arc(cx, sy, r, 0, Math.PI * 2);
      c.fill();
    }
    c.save();
    c.translate(cx, cy);
    c.scale(sel.scale, sel.scale);
    drawPiece(c, 0, 0, selectedCh >= "A" && selectedCh <= "Z", WORDS[selectedCh], pieceKey(selectedCh));
    c.restore();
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
  const now = performance.now();
  const reduce = prefersReducedMotion();
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr * viewScale, 0, 0, dpr * viewScale, 0, 0);
  ctx.clearRect(0, 0, W, H);

  // 棋盘底纹走缓存，每帧只贴图。
  const bg = ensureBackground();
  if (bg) {
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(bg, 0, 0, W, H);
    ctx.restore();
  } else {
    drawWood(ctx);
    drawBoardLines(ctx);
    drawCenterText(ctx);
  }

  // 走子动画期间先不显示上一着标记，等棋子落下后再亮起。
  const showMoveMark = !anim && !!props.lastStep;

  const selected = props.selected;
  const selectedCh = selected ? (props.rows[selected.y] ?? "").charAt(selected.x) : "";
  const selBlocked = !!(anim && selected && selected.x === anim.to.x && selected.y === anim.to.y);
  const sel = selected && !selBlocked && WORDS[selectedCh] ? selectionVisual(now, reduce) : null;

  drawPieces(ctx, now, sel);

  if (showMoveMark) drawLastMoveMarker(ctx, now, reduce);
  if (sel) drawSelectionHalo(ctx, now, sel, reduce);

  drawTips(ctx);
  drawCaptureBurst(ctx, now, reduce);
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
  emit("cellClick", viewX(col), viewY(row));
}

function onContextMenu(e: MouseEvent) {
  e.preventDefault();
  emit("contextMenu", e.clientX, e.clientY);
}

onMounted(() => {
  const el = canvas.value;
  if (!el) return;
  el.addEventListener("contextmenu", onContextMenu);
  ctx = el.getContext("2d");
  prevRows = props.rows.map((r) => r);
  draw();
  const col = el.closest<HTMLElement>(".board-col");
  ro = new ResizeObserver(() => fit());
  if (col) ro.observe(col);
  // 棋盘区（高度由 flex 分配）和局势图（高度可变）都会改变可用空间，一并观察。
  const area = el.closest<HTMLElement>(".board-area");
  if (area) ro.observe(area);
  const chart = col?.querySelector<HTMLElement>(".score-chart");
  if (chart) ro.observe(chart);
  fit();
  void loadPieces();
  void resolveBoardSkin(props.boardSkin ?? "").then((url) => loadBoardSkin(url));
  // 恢复局面时可能已存在上一着/选中，启动标记动画。
  if (hasAnimatedMarkers()) requestFrame();
});

onBeforeUnmount(() => {
  canvas.value?.removeEventListener("contextmenu", onContextMenu);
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
// 选中变化：记录弹起起点，并启动标记动画。
watch(
  () => props.selected,
  (cur, prev) => {
    if (cur && (!prev || prev.x !== cur.x || prev.y !== cur.y)) selEpoch = performance.now();
    if (!cur) selEpoch = 0;
    if (!prefersReducedMotion()) requestFrame();
    draw();
  },
  { deep: true }
);
watch(
  () => [props.flipped, props.tips],
  () => draw(),
  { deep: true }
);
// 棋盘皮肤更换：重新加载底图并刷新底纹缓存。
watch(
  () => props.boardSkin,
  (cur) => void resolveBoardSkin(cur ?? "").then((url) => loadBoardSkin(url))
);
</script>

<template>
  <canvas
    ref="canvas"
    class="board-canvas"
    @click="onClick"
  /></template>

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
