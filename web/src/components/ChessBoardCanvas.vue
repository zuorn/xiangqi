<script setup lang="ts">
import { onBeforeUnmount, onMounted, nextTick, ref, watch } from "vue";
import { clearBoardBusy, noteBoardBusy } from "../services/boardAnimation";
import {
  BOARD,
  loadBoardVisual,
  paintBoard,
  type BoardVisual
} from "../services/boardTheme";
import {
  drawPieceDisc,
  loadPieceVisual,
  pieceSpriteKey,
  type PieceVisual
} from "../services/pieceTheme";
import {
  consumeDragClick,
  dragState,
  pressPiece,
  registerBoardHitTest,
  unregisterBoardHitTest
} from "../services/editDrag";
import type { CellPoint, StepPair } from "../stores/game";
import {
  ANIMATE_MS,
  RING_PERIOD,
  useSettingsStore,
  type AnimateSpeed,
  type LastMoveMark,
  type RingSpeed,
  type SelectionStyle
} from "../stores/settings";
import { useThemeStore } from "../stores/theme";

const props = defineProps<{
  rows: string[];
  selected: CellPoint | null;
  lastStep: StepPair | null;
  flipped?: boolean;
  /** 左右镜像：仅横轴翻转（与 flipped 的上下+左右同时镜像区分），逻辑局面不变 */
  mirrored?: boolean;
  tips?: { rank: number; from: CellPoint; to: CellPoint }[];
  /** 走子动画速度：关 / 快 / 标准 / 慢。这是走子动画唯一的开关，"off" 时棋子直接落到目标格 */
  animateSpeed?: AnimateSpeed;
  /** 最后一步落子处的标记样式：旋转光圈 / 方框 */
  lastMoveMark?: LastMoveMark;
  /** 点选棋子时的表现：抬起 / 选择框 */
  selectionStyle?: SelectionStyle;
  /** 受威胁且无保护的己方棋子标红晕 */
  showThreat?: boolean;
  /** 光圈（光晕流光）旋转速度 */
  ringSpeed?: RingSpeed;
  /** 光晕深浅：0–100，同时控制白光晕与红晕浓淡；缺省按默认档 */
  haloStrength?: number;
  /** 光晕粗细：0–100，控制光带内外宽度；缺省按默认档 */
  haloWidth?: number;
  /** 受威胁棋子坐标集合（由上层按当前行棋方计算） */
  threatened?: CellPoint[];
  /** 棋盘上下两侧是否标出线路编号（九条纵线） */
  showCoords?: boolean;
  /** 自定义棋盘皮肤底图（绝对路径 / data URL）；空串用程序化木纹棋盘 */
  boardSkin?: string;
  /** 棋子皮肤：空串=默认贴图，"builtin:<id>"=内置材质，其余=自定义材质图 */
  pieceSkin?: string;
  /** 摆棋（编辑）模式：棋盘列下方会多出一条棋子盒，布局要跟着重算 */
  editing?: boolean;
}>();

const emit = defineEmits<{
  (e: "cellClick", x: number, y: number): void;
  (e: "contextMenu", clientX: number, clientY: number, cellX?: number, cellY?: number): void;
}>();

const { PIECE, PADDING, POS, W, H } = BOARD;

// Piece character colors (Tiantian Xiangqi style)
const TIP_FIRST = "#8e44ad";
const TIP_OTHER = "#27ae60";

// Traditional glyphs, as in the reference style.
const WORDS: Record<string, string> = {
  r: "車", n: "馬", b: "象", a: "士", k: "將", c: "炮", p: "卒",
  R: "車", N: "馬", B: "相", A: "仕", K: "帥", C: "炮", P: "兵"
};

const FACE_FONT = '"KaiTi", "STKaiti", "楷体", "Kaiti SC", "SimSun", "宋体", "Microsoft YaHei", serif';

const canvas = ref<HTMLCanvasElement | null>(null);
let ctx: CanvasRenderingContext2D | null = null;
let ro: ResizeObserver | null = null;
let viewScale = 1;

// —— 走棋动画 ——
// 走子动画：位移走“慢—快—慢”，只做平移不做抬起/缩放，
// 走子棋子带自身投影、始终压在最上层，被吃棋子留到落子瞬间才消失；时长随档位变化。

/**
 * 走子是否播动画：只看设置里的「动画速度」。
 * 系统的「减少动画」不在这里二次拦截——它只用来关掉光晕呼吸这类持续装饰，
 * 否则用户在设置里选了「标准 / 慢」，走子仍会被系统开关悄悄跳过，看起来像设置没生效。
 */
function moveAnimOn(): boolean {
  return (props.animateSpeed ?? "normal") !== "off";
}

/** 当前走子动画时长：随「动画速度」档位变化。 */
function moveDuration(): number {
  const speed = props.animateSpeed ?? "normal";
  if (speed === "off") return 0;
  return ANIMATE_MS[speed];
}

/** 光圈流光周期：随「光圈旋转速度」档位变化。 */
function ringPeriod(): number {
  return RING_PERIOD[props.ringSpeed ?? "normal"];
}

/**
 * 光晕深浅系数：0–100 映射到 0.35–1.35。
 * 0% 仍保留一圈清楚的底光，不会完全消失；100% 比原满强度再亮一档。
 */
function haloFactor(): number {
  const v = Number(props.haloStrength);
  const t = Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 64;
  return 0.35 + 1.0 * (t / 100);
}

/** 光晕粗细档位（0–100）。 */
function haloWidthT(): number {
  const v = Number(props.haloWidth);
  return Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 64;
}

/** 光晕内缘半径（格）：档位越低光带越窄、越贴棋子。 */
function haloInner(): number {
  return 0.34 - 0.08 * (haloWidthT() / 100);
}

/** 光晕外缘半径（格）：档位越高光带向外铺得越宽。 */
function haloOuter(): number {
  return 0.54 + 0.12 * (haloWidthT() / 100);
}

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

/**
 * 装饰性的持续动画（光晕流光、星点闪烁、选子弹簧）是否播放：
 * 走子动画选「关」时整块棋盘都静止；其余情况跟随系统「减少动画」。
 */
function decorOn(): boolean {
  return moveAnimOn() && !prefersReducedMotion();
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
  const duration = moveDuration();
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
  captureFx = null;
  pendingCapture =
    move.captured !== " " && WORDS[move.captured] ? { x: move.to.x, y: move.to.y } : null;
  draw();
  rafId = requestAnimationFrame(frame);
}

// 走子动画结束后，落点光晕/选中标记仍需持续动画（柔光起伏、星点呼吸）。
function hasAnimatedMarkers(): boolean {
  const now = performance.now();
  // 吃子特效与落点「亮起—收拢」属于走棋过场，跟随动画速度设置。
  if (captureFx && now - captureFx.start < EAT_MS) return true;
  if (markerEpoch && now - markerEpoch < 340) return true;
  // 持续呼吸类的效果跟随系统「减少动画」。
  if (!decorOn()) return false;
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
    if (!moveAnimOn()) {
      // 关掉动画：棋子直接落在目标格，落点标记也不做「亮起—收拢」。
      stopAnim();
      markerEpoch = 0;
      draw();
      if (hasAnimatedMarkers()) requestFrame();
    } else {
      startMoveAnim(diff);
    }
  } else if (diff.kind === "bulk") {
    // 新局、回放跳转等：停在最终局面上，取消可能残存的旧动画。
    stopAnim();
    markerEpoch = props.lastStep && moveAnimOn() ? performance.now() : 0;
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
  // 翻转与镜像都翻横轴：同时生效时互相抵消，所以用异或
  const invert = !!props.flipped !== !!props.mirrored;
  return invert ? 8 - x : x;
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
  // 纯净模式会收起局势图（display: none）：这时不再预留它的最小高度，
  // 否则棋盘会白白矮一截、没法真正最大化。
  const chartMin =
    chart && getComputedStyle(chart).display !== "none"
      ? parseFloat(getComputedStyle(chart).minHeight) || 100
      : 0;
  // 摆棋模式：棋盘列下方多了一条棋子盒（+窄窗口时的功能按钮），高度同样要从预算里扣掉
  const dock = col.querySelector<HTMLElement>(".edit-dock");
  let dockH = dock?.offsetHeight ?? 0;
  // 摆棋时棋子盒里的棋子要和棋盘上的棋子一样大（直径 = 0.89 格），
  // 而棋子盒的高度又反过来吃棋盘的高度预算：先用当前棋子盒高度估一版棋盘，
  // 把 --piece-d 写出去，再量一次棋子盒的真实高度，迭代到两者稳定（通常两轮收敛）。
  let scale = 0;
  for (let pass = 0; pass < 3; pass += 1) {
    const budgetH =
      col.clientHeight - (nav?.offsetHeight ?? 34) - colGap - chartMin - dockH - padY;
    // 窗口矮到连局势图最小高度都放不下时，退回“只扣导航条”的口径，
    // 让棋盘继续按剩余空间缩小，而不是停在旧尺寸把下面顶出可视区。
    const availH =
      budgetH > 0 ? budgetH : Math.max(0, col.clientHeight - (nav?.offsetHeight ?? 34) - padY);
    if (!(availW > 0) || !(availH > 0)) return;
    scale = Math.min(availW / W, availH / H, MAX_SCALE);
    if (!(scale > 0)) return;
    if (!dock) break;
    // 棋子盒里的棋子要和棋盘上的棋子同尺寸：--piece-cell 是一格，
    // --piece-d 是棋盘上一枚棋子实际的直径（0.89 格，和 drawPieceDisc 的半径比例一致）。
    col.style.setProperty("--piece-cell", `${(PIECE * scale).toFixed(2)}px`);
    col.style.setProperty("--piece-d", `${(PIECE * 0.89 * scale).toFixed(2)}px`);
    const nextH = dock.offsetHeight;
    if (Math.abs(nextH - dockH) < 0.5) break;
    dockH = nextH;
  }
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


// —— 落点 / 选中 标记动画 ——
// 参考站点：刚走的棋子在落点外罩一圈柔白“光晕”，起点留一颗小星；
// 选中则是弹簧放大 + 轻抬 + 冷色光晕。
const HALO_WHITE = "255, 251, 240";
const HALO_BLUE_LIGHT = "168, 208, 255";
/* 受威胁红晕：外圈偏暖橙、内圈偏深红，贴合棋子边缘晕开 */
const THREAT_RED_INNER = "214, 48, 38";
const THREAT_RED_OUTER = "255, 122, 66";
// 选中抬起：放大一档（参考示意图里被拿起的棋子明显更大）+ 上浮 + 右下定向投影。
const SEL_SCALE = 1.22;
const SEL_KEYS: Array<[number, number]> = [
  [0, 1],
  [70, 1.25],
  [150, 1.205],
  [230, 1.235],
  [300, SEL_SCALE]
];
// 抬起高度（约一格的十分之一）与抬升时长。
const SEL_LIFT = PIECE * 0.1;
const SEL_LIFT_MS = 190;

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

/** 抬起曲线：快速上浮并轻微过冲，落定时停在抬升高度。 */
function springLift(age: number): number {
  const k = Math.min(1, Math.max(0, age / SEL_LIFT_MS));
  const e = 1 - Math.pow(1 - k, 3);
  const over = k > 0.55 ? 0.12 * Math.sin((Math.PI * (k - 0.55)) / 0.45) : 0;
  return Math.max(0, e + over);
}

function selectionVisual(now: number, reduce: boolean) {
  const age = selEpoch ? now - selEpoch : 100000;
  // 棋子实际墨迹尺寸（皮肤自带 alpha 包围盒），用来算边缘可放大/可上浮的余量。
  const half = PIECE * 0.5 * Math.max(1, pieceVisual.box || 1.25);
  const cx = POS + PIECE * (props.selected ? viewX(props.selected.x) : 0);
  const cy = POS + PIECE * (props.selected ? viewY(props.selected.y) : 0);
  const room = Math.min(cx, cy, W - cx, H - cy) - 2;
  // 贴边的格子上限收紧，避免放大后的棋子在棋盘边缘被切掉一块。
  const capScale = Math.max(1, room / half);
  const settled = Math.min(SEL_SCALE, capScale);
  const settleLift = Math.max(0, Math.min(SEL_LIFT, cy - half * settled - 2));
  // 系统关闭动态效果时不做弹簧动画，但保留「被拿起」的静态姿态（放大 + 抬起 + 投影）。
  if (reduce) return { scale: settled, lift: settleLift, pulse: 1 };
  const scale = Math.min(springScale(age), capScale, SEL_SCALE + 0.03);
  const want = springLift(age) * SEL_LIFT;
  const lift = Math.max(0, Math.min(want, cy - half * scale - 2));
  const pulse = 0.82 + 0.18 * Math.sin((now / 1000) * ((Math.PI * 2) / 2.6));
  return { scale, lift, pulse };
}

/** 选择框：在棋子四角画短直角括线，对应「选择框」样式。 */
function drawSelectionBox(
  c: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale: number
) {
  const half = PIECE * 0.5 * scale;
  const len = PIECE * 0.16;
  const gap = PIECE * 0.03;
  c.save();
  c.strokeStyle = "rgba(120, 170, 255, 0.95)";
  c.lineWidth = PIECE / 34;
  c.lineCap = "round";
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const x0 = cx + sx * (half - gap);
      const y0 = cy + sy * (half - gap);
      c.beginPath();
      c.moveTo(x0 - sx * len, y0);
      c.lineTo(x0, y0);
      c.lineTo(x0, y0 - sy * len);
      c.stroke();
    }
  }
  c.restore();
}

/** 落点方框：棋子外沿一圈浅色矩形描边，对应「方框」标记样式。 */
function drawLastMoveBox(c: CanvasRenderingContext2D, cx: number, cy: number) {
  const half = PIECE * 0.47;
  const r = PIECE * 0.1;
  c.save();
  c.strokeStyle = "rgba(255, 251, 240, 0.9)";
  c.lineWidth = PIECE / 30;
  c.beginPath();
  c.moveTo(cx - half + r, cy - half);
  c.lineTo(cx + half - r, cy - half);
  c.arcTo(cx + half, cy - half, cx + half, cy - half + r, r);
  c.lineTo(cx + half, cy + half - r);
  c.arcTo(cx + half, cy + half, cx + half - r, cy + half, r);
  c.lineTo(cx - half + r, cy + half);
  c.arcTo(cx - half, cy + half, cx - half, cy + half - r, r);
  c.lineTo(cx - half, cy - half + r);
  c.arcTo(cx - half, cy - half, cx - half + r, cy - half, r);
  c.closePath();
  c.stroke();
  c.restore();
}

/**
 * 受威胁红晕：紧贴棋子外缘一圈暖红柔光，内深外浅自然淡出，
 * 不铺大面积雾状底色（参考图：红橙光顺着棋子轮廓晕开）。
 */
function drawThreatGlow(c: CanvasRenderingContext2D, x: number, y: number) {
  // 盘面视觉重心偏左上（棋子投影落在右下），光晕中心同步往左上挪一点，
  // 避免右下光边被投影吃掉、出现一圈缺口。
  const hx = x - PIECE * 0.028;
  const hy = y - PIECE * 0.028;
  const k = haloFactor();
  const inner = PIECE * haloInner();
  const outer = PIECE * haloOuter();
  // 底色柔环：暖红由内向外晕开。
  const g = c.createRadialGradient(hx, hy, inner, hx, hy, outer);
  g.addColorStop(0, `rgba(${THREAT_RED_INNER}, 0)`);
  g.addColorStop(0.2, `rgba(${THREAT_RED_INNER}, ${0.66 * k})`);
  g.addColorStop(0.55, `rgba(${THREAT_RED_OUTER}, ${0.42 * k})`);
  g.addColorStop(1, `rgba(${THREAT_RED_OUTER}, 0)`);
  c.fillStyle = g;
  c.beginPath();
  c.arc(hx, hy, outer, 0, Math.PI * 2);
  c.fill();

  // 透亮高光内环：贴近棋子边缘一道细亮边，做出水晶般的折射感。
  const ringR = PIECE * (haloInner() + 0.05);
  const rg = c.createRadialGradient(hx, hy, ringR - PIECE * 0.03, hx, hy, ringR + PIECE * 0.03);
  rg.addColorStop(0, `rgba(255, 196, 150, ${0.5 * k})`);
  rg.addColorStop(0.5, `rgba(255, 122, 66, ${0.28 * k})`);
  rg.addColorStop(1, `rgba(255, 122, 66, 0)`);
  c.fillStyle = rg;
  c.beginPath();
  c.arc(hx, hy, ringR + PIECE * 0.03, 0, Math.PI * 2);
  c.fill();
}

// 贴身柔光：光带集中在棋子外沿一圈，内缘藏进棋子下方，外缘快速淡出。
function drawSoftHalo(
  c: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  color: string,
  alpha: number,
  scale = 1
) {
  const hx = cx - PIECE * 0.028 * scale;
  const hy = cy - PIECE * 0.028 * scale;
  const inner = PIECE * 0.435 * scale;
  const outer = PIECE * 0.555 * scale;
  const g = c.createRadialGradient(hx, hy, inner, hx, hy, outer);
  g.addColorStop(0, `rgba(${color}, 0)`);
  g.addColorStop(0.2, `rgba(${color}, ${0.55 * alpha})`);
  g.addColorStop(0.45, `rgba(${color}, ${0.72 * alpha})`);
  g.addColorStop(0.75, `rgba(${color}, ${0.28 * alpha})`);
  g.addColorStop(1, `rgba(${color}, 0)`);
  c.fillStyle = g;
  c.beginPath();
  c.arc(hx, hy, outer, 0, Math.PI * 2);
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
  // 跟随柔光一起左上偏移，光斑始终落在光带范围内。
  const hx = cx - PIECE * 0.028 * scale;
  const hy = cy - PIECE * 0.028 * scale;
  for (let i = 0; i < 2; i++) {
    const a = phase + i * Math.PI;
    const bx = hx + Math.cos(a) * ring;
    const by = hy + Math.sin(a) * ring;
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
  c.arc(cx, cy, PIECE * 0.34, 0, Math.PI * 2);
  c.stroke();

  c.save();
  c.translate(cx, cy);
  c.scale(twinkle, twinkle);

  const dot = c.createRadialGradient(0, 0, 0, 0, 0, PIECE * 0.11);
  dot.addColorStop(0, `rgba(${HALO_WHITE}, 0.9)`);
  dot.addColorStop(0.45, `rgba(${HALO_WHITE}, 0.28)`);
  dot.addColorStop(1, `rgba(${HALO_WHITE}, 0)`);
  c.fillStyle = dot;
  c.beginPath();
  c.arc(0, 0, PIECE * 0.11, 0, Math.PI * 2);
  c.fill();

  const s = PIECE * 0.13;
  const w = s * 0.22;
  c.shadowColor = `rgba(${HALO_WHITE}, 0.7)`;
  c.shadowBlur = PIECE * 0.07;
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

  // 方框样式：只画一圈矩形描边，不画柔白光晕与流光。
  if (props.lastMoveMark === "box") {
    drawLastMoveBox(c, cx, cy);
    drawOriginSpark(c, step.from, now, reduce);
    return;
  }

  let settle = 1;
  let boost = 1;
  // 落点「亮起—收拢」是走子动画的收尾，跟随动画速度设置；
  // 之后的柔光呼吸（pulse / 流光）跟随系统「减少动画」。
  if (markerEpoch) {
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
  if (!reduce) drawHaloSheen(c, now, cx, cy, HALO_WHITE, Math.min(1, 0.8 * boost), ringPeriod(), settle);

  drawOriginSpark(c, step.from, now, reduce);
}

// 选中标记：弹簧抬起（光环随棋子一起放大、上浮）；抬起效果已足够，不再叠加柔光与流光。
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

  // 选择框样式：四角括线。
  if (props.selectionStyle === "box") {
    drawSelectionBox(c, cx, cy, vis.scale);
    return;
  }
}
// 棋盘底纹（主题纹理 / 自定义底图、格线、河界字）缓存到离屏画布，动画帧只需贴图，
// 避免每帧重绘上百条纹理曲线。
let bgCanvas: HTMLCanvasElement | null = null;
let bgStamp = "";

// 当前棋盘存储值（""=默认皮肤 / "skin:<id>"=棋盘皮肤 / "builtin:<id>" / 自定义图片路径）。
let boardStored = "";
let boardVisual: BoardVisual = { themeId: "loading", customImg: null, skin: null };

/** 应用棋盘皮肤：程序化主题直接可画；皮肤图与自定义图片需要先解码。 */
async function applyBoardSkin(stored: string) {
  boardStored = (stored ?? "").trim();
  invalidateBackground();
  const visual = await loadBoardVisual(boardStored);
  // 加载过程中可能已切换到别的棋盘，丢弃过期结果。
  if (boardStored !== (stored ?? "").trim()) return;
  boardVisual = visual;
  invalidateBackground();
}

function invalidateBackground() {
  bgStamp = "";
  draw();
}

// 当前棋子存储值（""=默认皮肤，"skin:<id>"=棋子皮肤，"builtin:<id>"=内置材质，其余=自定义材质图）。
let pieceStored = "";
let pieceVisual: PieceVisual = { themeId: "loading", customImg: null, sprites: null, box: 1 };

/** 应用棋子皮肤：内置材质立即可画；皮肤贴图与自定义材质图需要先解码。 */
async function applyPieceSkin(stored: string) {
  pieceStored = (stored ?? "").trim();
  draw();

  const want = pieceStored;
  const visual = await loadPieceVisual(want);
  // 加载期间若已切到别的棋子，丢弃过期结果。
  if (pieceStored !== want) return;
  pieceVisual = visual;
  draw();
}

function ensureBackground(): HTMLCanvasElement | null {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const w = Math.round(W * dpr);
  const h = Math.round(H * dpr);
  // 线路编号随翻转换边，所以编号开关与 flipped 都要进标记，否则缓存的底图会停在旧的那一版。
  const stamp = `${w}x${h}|${boardStored}|${props.showCoords === false ? 0 : 1}|${props.flipped ? 1 : 0}`;
  if (!bgCanvas) bgCanvas = document.createElement("canvas");
  if (bgCanvas.width !== w) bgCanvas.width = w;
  if (bgCanvas.height !== h) bgCanvas.height = h;
  if (bgStamp === stamp) return bgCanvas;
  const bctx = bgCanvas.getContext("2d");
  if (!bctx) return null;
  bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  bctx.clearRect(0, 0, W, H);
  paintBoard(bctx, {
    themeId: boardVisual.themeId,
    customImg: boardVisual.customImg,
    skin: boardVisual.skin,
    riverText: "RCHESS",
    labels: props.showCoords !== false,
    flipped: !!props.flipped
  });
  bgStamp = stamp;
  syncBoardBaseColor(bgCanvas);
  return bgCanvas;
}

// 棋盘底色：把纯棋盘背景缩成 8×8 取平均，抹掉格线与楚河字，
// 只留下这块棋盘的木纹主色，写进 --board-bg 供棋子盒等部件沿用同一主题色。
let bgAvgCanvas: HTMLCanvasElement | null = null;
function syncBoardBaseColor(bg: HTMLCanvasElement) {
  const host = canvas.value?.closest<HTMLElement>(".board-col");
  if (!host) return;
  if (!bgAvgCanvas) bgAvgCanvas = document.createElement("canvas");
  bgAvgCanvas.width = 8;
  bgAvgCanvas.height = 8;
  const g = bgAvgCanvas.getContext("2d");
  if (!g) return;
  try {
    g.clearRect(0, 0, 8, 8);
    // 四边各裁掉 12%，避开棋盘外框的深色木边
    const inset = Math.round(bg.width * 0.12);
    g.drawImage(
      bg,
      inset,
      inset,
      Math.max(1, bg.width - inset * 2),
      Math.max(1, bg.height - inset * 2),
      0,
      0,
      8,
      8
    );
    const data = g.getImageData(0, 0, 8, 8).data;
    // 取平均时丢掉偏暗的像素：格线、楚河字、外框都会把底色拉灰，
    // 只用较亮的一半算均值，得到的才是这块棋盘真正的木纹主色。
    const px: Array<[number, number, number, number]> = [];
    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      px.push([data[i], data[i + 1], data[i + 2], lum]);
    }
    px.sort((a, b) => a[3] - b[3]);
    const bright = px.slice(Math.floor(px.length * 0.5));
    let r = 0;
    let gg = 0;
    let b = 0;
    for (const [cr, cg, cb] of bright) {
      r += cr;
      gg += cg;
      b += cb;
    }
    const n = bright.length || 1;
    host.style.setProperty(
      "--board-bg",
      `rgb(${Math.round(r / n)}, ${Math.round(gg / n)}, ${Math.round(b / n)})`
    );
  } catch {
    // 自定义底图可能污染画布（跨源读像素被拒）：留空，CSS 里有兜底色
    host.style.removeProperty("--board-bg");
  }
}

// 吃子特效：白闪 → 金环 → 墨底 → 放射金光 → 金色“吃”印章，叠在落点之上。
// 它是走子的收尾效果，只在走子动画真正播放过时出现（animateSpeed 为「关」时不会创建）。
function drawCaptureBurst(c: CanvasRenderingContext2D, now: number) {
  if (!captureFx) return;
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

/** 当前棋子的贴图：皮肤按兵种取图；程序化材质与自定义材质图返回 null。 */
function pieceBitmap(ch: string): HTMLImageElement | null {
  return pieceVisual.sprites?.get(pieceSpriteKey(ch)) ?? null;
}

function drawPiece(c: CanvasRenderingContext2D, x: number, y: number, isRed: boolean, word: string, ch: string) {
  drawPieceDisc(c, {
    themeId: pieceVisual.themeId,
    customImg: pieceVisual.customImg,
    bitmapImg: pieceBitmap(ch),
    bitmapBox: pieceVisual.box,
    isRed,
    word,
    x,
    y,
    size: PIECE
  });
}

/** 选中棋子的贴图绘制：先画到离屏画布，再带“右下投影”贴回主画布。 */
let raisedCanvas: HTMLCanvasElement | null = null;

function drawRaisedPiece(
  c: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  ch: string,
  scale: number,
  shadowK: number
) {
  const isRed = ch >= "A" && ch <= "Z";
  const box = PIECE * Math.max(1.3, pieceVisual.box || 1.25);
  if (!raisedCanvas) raisedCanvas = document.createElement("canvas");
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const px = Math.round(box * dpr);
  if (raisedCanvas.width !== px || raisedCanvas.height !== px) {
    raisedCanvas.width = px;
    raisedCanvas.height = px;
  }
  const o = raisedCanvas.getContext("2d");
  const s = px / box;
  if (o) {
    o.setTransform(1, 0, 0, 1, 0, 0);
    o.clearRect(0, 0, px, px);
    o.setTransform(s, 0, 0, s, px / 2, px / 2);
    drawPiece(o, 0, 0, isRed, WORDS[ch], ch);
  }

  c.save();
  c.translate(cx, cy);
  c.scale(scale, scale);
  // 光从左上打过来，影子落向右下；影子越重，抬得越高。
  c.shadowColor = `rgba(26, 13, 2, ${0.5 * shadowK})`;
  c.shadowBlur = PIECE * 0.13;
  c.shadowOffsetX = PIECE * 0.04;
  c.shadowOffsetY = PIECE * 0.1;
  c.drawImage(raisedCanvas, -box / 2, -box / 2, box, box);
  c.restore();
}

function drawPieces(
  c: CanvasRenderingContext2D,
  now: number,
  sel: { scale: number; lift: number } | null
) {
  let selectedCh = "";
  const threatSet = new Set(
    (props.threatened ?? []).map((p) => `${p.x},${p.y}`)
  );
  const showThreat = props.showThreat !== false;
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
      const x = POS + PIECE * viewX(col);
      const y = POS + PIECE * viewY(row);
      if (showThreat && threatSet.has(`${col},${row}`)) drawThreatGlow(c, x, y);
      drawPiece(c, x, y, ch >= "A" && ch <= "Z", word, ch);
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
        drawPiece(c, POS + PIECE * viewX(anim.to.x), POS + PIECE * viewY(anim.to.y), anim.captured >= "A" && anim.captured <= "Z", WORDS[anim.captured], anim.captured);
        c.restore();
      }
    }

    // 走子：纯平移（慢—快—慢），不做抬起/缩放，最后绘制保证压在最上层。
    const p = easeInOutCubic(t);
    const px = POS + PIECE * (viewX(anim.from.x) + (viewX(anim.to.x) - viewX(anim.from.x)) * p);
    const py = POS + PIECE * (viewY(anim.from.y) + (viewY(anim.to.y) - viewY(anim.from.y)) * p);
    drawPiece(c, px, py, anim.ch >= "A" && anim.ch <= "Z", WORDS[anim.ch], anim.ch);
  }

  // 选中棋子：放大 + 抬起 + 右下投影，绘制在最上层。
  if (sel && selectedCh && props.selected) {
    const cx = POS + PIECE * viewX(props.selected.x);
    const cy = POS + PIECE * viewY(props.selected.y) - sel.lift;
    // 选择框样式不做抬起阴影；抬起样式保留原位接触阴影。
    const liftStyle = props.selectionStyle !== "box";
    const k = Math.max(0, Math.min(1, sel.lift / SEL_LIFT));
    if (liftStyle && k > 0.02) {
      // 原位留一小片压暗：棋子被拿起后，棋盘上仍有落点重心。
      const restY = POS + PIECE * viewY(props.selected.y) + PIECE * 0.03;
      c.save();
      c.translate(cx, restY);
      c.scale(1, 0.38);
      const r = PIECE * 0.42;
      const g = c.createRadialGradient(0, 0, PIECE * 0.04, 0, 0, r);
      g.addColorStop(0, `rgba(20, 10, 2, ${0.2 * k})`);
      g.addColorStop(0.6, `rgba(20, 10, 2, ${0.09 * k})`);
      g.addColorStop(1, "rgba(20, 10, 2, 0)");
      c.fillStyle = g;
      c.beginPath();
      c.arc(0, 0, r, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }
    if (liftStyle) {
      drawRaisedPiece(c, cx, cy, selectedCh, sel.scale, k);
    } else {
      c.save();
      c.translate(cx, cy);
      c.scale(sel.scale, sel.scale);
      drawPiece(c, 0, 0, selectedCh >= "A" && selectedCh <= "Z", WORDS[selectedCh], selectedCh);
      c.restore();
    }
  }
}

/** 拖拽落点提示：光标所在格套一圈冷色光晕 + 细环，松手就落在这里 */
function drawDropTarget(c: CanvasRenderingContext2D, cell: CellPoint) {
  const cx = POS + PIECE * viewX(cell.x);
  const cy = POS + PIECE * viewY(cell.y);
  c.save();
  drawSoftHalo(c, cx, cy, HALO_BLUE_LIGHT, 0.34);
  c.strokeStyle = `rgba(${HALO_BLUE_LIGHT}, 0.72)`;
  c.lineWidth = PIECE / 34;
  c.beginPath();
  c.arc(cx, cy, PIECE * 0.5, 0, Math.PI * 2);
  c.stroke();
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
  const now = performance.now();
  // 这里只控制装饰类动画是否「静止」（跟随系统减少动画）；走子是否滑动由 animateSpeed 决定。
  const reduce = !decorOn();
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr * viewScale, 0, 0, dpr * viewScale, 0, 0);
  ctx.clearRect(0, 0, W, H);

  // 棋盘底纹走缓存，每帧只贴图。
  const bg = ensureBackground();
  if (bg) {
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bg, 0, 0, W, H);
    ctx.restore();
  } else {
    paintBoard(ctx, {
      themeId: boardVisual.themeId,
      customImg: boardVisual.customImg,
      skin: boardVisual.skin,
      riverText: "RCHESS"
    });
  }

  // 走子动画期间先不显示上一着标记，等棋子落下后再亮起。
  const showMoveMark = !anim && !!props.lastStep;

  const selected = props.selected;
  const selectedCh = selected ? (props.rows[selected.y] ?? "").charAt(selected.x) : "";
  const selBlocked = !!(anim && selected && selected.x === anim.to.x && selected.y === anim.to.y);
  const sel = selected && !selBlocked && WORDS[selectedCh] ? selectionVisual(now, reduce) : null;

  drawPieces(ctx, now, sel);

  // 拖拽中：光标所在格亮一圈，提示松手会落在哪里
  if (dragState.active && dragState.cell) drawDropTarget(ctx, dragState.cell);

  if (showMoveMark) drawLastMoveMarker(ctx, now, reduce);
  if (sel) drawSelectionHalo(ctx, now, sel, reduce);

  drawTips(ctx);
  drawCaptureBurst(ctx, now);
}

/** 屏幕坐标 → 棋盘格子（摆棋拖拽的落点判定，翻转时同样换算） */
function hitTestCell(clientX: number, clientY: number): CellPoint | null {
  const el = canvas.value;
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const x = ((clientX - rect.left) * W) / rect.width;
  const y = ((clientY - rect.top) * H) / rect.height;
  const col = Math.floor((x - PADDING) / PIECE);
  const row = Math.floor((y - PADDING) / PIECE);
  if (col < 0 || col > 8 || row < 0 || row > 9) return null;
  return { x: viewX(col), y: viewY(row) };
}

/** 摆棋时按住棋盘上的棋子：拖过阈值就把它拿起来跟着光标走 */
function onPointerDown(e: PointerEvent) {
  if (!props.editing || e.button !== 0) return;
  const cell = hitTestCell(e.clientX, e.clientY);
  if (!cell) return;
  const ch = (props.rows[cell.y] ?? "").charAt(cell.x);
  if (!WORDS[ch]) return;
  pressPiece(ch, "board", cell, e);
}

function onClick(e: MouseEvent) {
  // 刚从棋盘上拖过来的那一下，不能再当成普通点击（否则会又被“拿起”一次）
  if (consumeDragClick()) return;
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
  const el = canvas.value;
  let cellX: number | undefined;
  let cellY: number | undefined;
  if (el) {
    const rect = el.getBoundingClientRect();
    const x = ((e.clientX - rect.left) * W) / rect.width;
    const y = ((e.clientY - rect.top) * H) / rect.height;
    const col = Math.floor((x - PADDING) / PIECE);
    const row = Math.floor((y - PADDING) / PIECE);
    // 摆棋时右键要落到具体格子上（拿走那颗子），落在棋盘外则不回传坐标
    if (col >= 0 && col <= 8 && row >= 0 && row <= 9) {
      cellX = viewX(col);
      cellY = viewY(row);
    }
  }
  emit("contextMenu", e.clientX, e.clientY, cellX, cellY);
}

onMounted(() => {
  const el = canvas.value;
  if (!el) return;
  el.addEventListener("contextmenu", onContextMenu);
  // 摆棋拖拽需要反向换算：把屏幕坐标交给棋盘来落格
  registerBoardHitTest(hitTestCell);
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
  watchDock();
  fit();
  void applyBoardSkin(props.boardSkin ?? "");
  void applyPieceSkin(props.pieceSkin ?? "");
  // 恢复局面时可能已存在上一着/选中，启动标记动画。
  if (hasAnimatedMarkers()) requestFrame();
});

/** 摆棋时棋盘列下方会多出一条棋子盒：高度一变就要重新算棋盘尺寸 */
let dockRo: ResizeObserver | null = null;

function watchDock() {
  dockRo?.disconnect();
  dockRo = null;
  const dock = canvas.value
    ?.closest<HTMLElement>(".board-col")
    ?.querySelector<HTMLElement>(".edit-dock");
  if (!dock) return;
  dockRo = new ResizeObserver(() => fit());
  dockRo.observe(dock);
}

watch(
  () => props.editing,
  () => {
    // 棋子盒是随 props.editing 一起挂载 / 卸载的，等 DOM 更新后再量
    nextTick(() => {
      watchDock();
      fit();
    });
  }
);

onBeforeUnmount(() => {
  canvas.value?.removeEventListener("contextmenu", onContextMenu);
  unregisterBoardHitTest(hitTestCell);
  ro?.disconnect();
  ro = null;
  dockRo?.disconnect();
  dockRo = null;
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
  () => [props.flipped, props.tips, props.lastMoveMark, props.selectionStyle, props.showThreat, props.threatened, props.ringSpeed, props.showCoords, props.haloStrength, props.haloWidth],
  () => draw(),
  { deep: true }
);
// 动画速度切到「关」时，正在滑的棋子立刻落定，避免停在半路。
watch(
  () => props.animateSpeed,
  (cur) => {
    if (cur === "off") {
      stopAnim();
      markerEpoch = 0;
      draw();
    }
  }
);
// 摆棋拖拽：落点提示随光标所在格变化重绘
watch(
  () => [dragState.active, dragState.cell?.x ?? -1, dragState.cell?.y ?? -1],
  () => draw()
);
// 棋盘皮肤更换（内置主题或自定义图片）：重算底纹并刷新缓存。
watch(
  () => props.boardSkin,
  (cur) => void applyBoardSkin(cur ?? "")
);

// 明暗切换或「深色模式用夜间棋盘」开关变化：默认棋盘的解析结果会变，需重算底纹。
const skinPrefs = useSettingsStore();
const themeStore = useThemeStore();
watch(
  () => [themeStore.resolved, skinPrefs.skin.darkBoard],
  () => void applyBoardSkin(props.boardSkin ?? "")
);

// 棋子皮肤更换（内置材质或自定义材质图）。
watch(
  () => props.pieceSkin,
  (cur) => void applyPieceSkin(cur ?? "")
);
</script>

<template>
  <canvas
    ref="canvas"
    class="board-canvas"
    :class="{ 'can-drag': editing, dragging: dragState.active }"
    @click="onClick"
    @pointerdown="onPointerDown"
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

/* 摆棋时棋盘上的子能拖着换位置：按下去是「抓住」的手型 */
.board-canvas.can-drag {
  cursor: grab;
  touch-action: none;
}

.board-canvas.dragging {
  cursor: grabbing;
}
</style>
