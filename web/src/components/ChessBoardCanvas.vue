<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, nextTick, ref, watch } from "vue";
import { clearBoardBusy, noteBoardBusy } from "../services/boardAnimation";
import {
  BOARD,
  loadBoardVisual,
  paintBoard,
  riverTone,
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
  type SelectionStyle,
  type SketchColor,
  type SketchWidth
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
  /** 落点提示：选中棋子的每个合法落点与危险等级（0 安全 / 1 会被吃不亏 / 2 亏子） */
  moveHints?: { x: number; y: number; danger: number; capture: string | null }[];
  /** 棋盘上下两侧是否标出线路编号（九条纵线） */
  showCoords?: boolean;
  /** 自定义棋盘皮肤底图（绝对路径 / data URL）；空串用程序化木纹棋盘 */
  boardSkin?: string;
  /** 棋子皮肤：空串=默认贴图，"builtin:<id>"=内置材质，其余=自定义材质图 */
  pieceSkin?: string;
  /** 摆棋（编辑）模式：棋盘列下方会多出一条棋子盒，布局要跟着重算 */
  editing?: boolean;
  /** 推演箭头（手绘）：开启后可在棋盘上拖出箭头；摆棋时自动失效 */
  sketchArrows?: boolean;
  /** 推演箭头颜色档 */
  sketchColor?: SketchColor;
  /** 推演箭头粗细档 */
  sketchWidth?: SketchWidth;
  /** 棋谱复盘的角标：画在该手落点的右上角（逻辑坐标，翻转/镜像由棋盘自己处理） */
  glyph?: {
    x: number;
    y: number;
    text: string;
    tone: "good" | "warn" | "bad" | "book";
  } | null;
}>();

const emit = defineEmits<{
  (e: "cellClick", x: number, y: number): void;
  (e: "contextMenu", clientX: number, clientY: number, cellX?: number, cellY?: number): void;
}>();

const { PIECE, PADDING, POS, W, H } = BOARD;

// Piece character colors (Tiantian Xiangqi style)
const TIP_FIRST = "#8e44ad";
const TIP_OTHER = "#27ae60";

/** 复盘角标的配色：好棋绿、一般蓝、问题橙/红，谱着用低调的青灰 */
const GLYPH_COLORS: Record<"good" | "warn" | "bad" | "book", string> = {
  good: "rgba(46, 158, 95, 0.94)",
  warn: "rgba(214, 137, 16, 0.94)",
  bad: "rgba(192, 57, 43, 0.94)",
  book: "rgba(74, 111, 165, 0.94)"
};

/**
 * 推演箭头配色：只定颜色，笔触完全沿用引擎提示箭头那一套
 * （宽燕尾头 + 箭杆中点圆形序号），视觉上才是一组东西。
 */
const SKETCH_COLORS: Record<SketchColor, string> = {
  orange: "rgba(240, 140, 26, 0.72)",
  blue: "rgba(52, 131, 255, 0.72)",
  green: "rgba(46, 160, 90, 0.72)",
  purple: "rgba(135, 86, 196, 0.72)"
};

/** 粗细档：1 就是提示箭头本身的笔触，其它档只做整体缩放 */
const SKETCH_SCALES: Record<SketchWidth, number> = {
  thin: 0.82,
  normal: 1,
  bold: 1.2
};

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
// 待绘制脏标记：状态变化只置位，绘制合并到下一帧。
let needsDraw = true;
// 画布上是否已经有一帧真实内容（用于判断 resizing 时有没有可拉伸的旧帧）。
let hasFrame = false;

// —— 静态层缓存 ——
// 底图 + 全部静止棋子（含受威胁红晕）绘制一次后缓存在离屏画布上，
// 之后每个动画帧只贴这一张图，再画移动中的棋子 / 标记 / 箭头等少量动态元素。
// 之前每帧都要重画 32 枚棋子 + 每枚的投影，才是动画掉帧的主因。
let baseCanvas: HTMLCanvasElement | null = null;
let baseStamp = "";

// —— 棋子精灵缓存 ——
// 同一枚棋子在当前尺寸下只渲染一次，之后每帧一次 drawImage。
// 程序化材质省掉的是一整套径向/线性渐变加文字阴影。
const pieceSprites = new Map<string, HTMLCanvasElement>();
let spriteEpoch = 0;

// 标记动画的时间基准：落子完成时刻（涟漪起点）、选中时刻（弹起起点）。
let markerEpoch = 0;
let selEpoch = 0;
// 落点提示淡入的时间基准：换一颗子时重新计，避免提示硬闪出来。
let hintEpoch = 0;

// 吃子特效：落点闪白 + 金色“吃”印章 + 放射金光，约 0.56s。
const EAT_MS = 470;
// 标记呼吸（柔光起伏 + 流光）的重绘节流：约 30fps 足够，不必跟满帧。
const MARKER_FRAME_MS = 28;
// 落点光晕的呼吸时长：之后停在最后一帧，不再常驻占用渲染线程。
const BREATH_MS = 10_000;
// 选中棋子弹起（弹簧 + 抬升）的时长，超过之后保持静态姿态、停止逐帧重绘。
const SEL_ANIM_MS = 340;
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
  requestDraw();
}

// 走子动画结束后，落点光晕/选中标记仍需持续动画（柔光起伏、星点呼吸）。
function hasAnimatedMarkers(): boolean {
  const now = performance.now();
  // 吃子特效与落点「亮起—收拢」属于走棋过场，跟随动画速度设置。
  if (captureFx && now - captureFx.start < EAT_MS) return true;
  if (markerEpoch && now - markerEpoch < SEL_ANIM_MS) return true;
  // 落点提示的淡入只有一百来毫秒，跟着选中一起亮起来就行。
  if (hintEpoch && now - hintEpoch < HINT_FADE_MS) return true;
  // 持续呼吸类的效果跟随系统「减少动画」。
  if (!decorOn()) return false;
  // 选中棋子的弹簧抬手只有 340ms，抬到位之后就是静态画面；
  // 之前只要「有选中」就永远满帧空跑，白白占着主线程。
  if (props.selected && selEpoch && now - selEpoch < SEL_ANIM_MS) return true;
  // 落点光晕的呼吸/流光按设计是常驻的，但常驻重绘会一直占着渲染线程；
  // 这里只让它呼吸一段时间，之后停在最后一帧（视觉上仍是那圈光晕）。
  if (props.lastStep && markerEpoch && now - markerEpoch < BREATH_MS) return true;
  return false;
}

function requestFrame() {
  if (rafId) return;
  rafId = requestAnimationFrame(frame);
}

/**
 * 统一重绘入口：所有 watch / 状态变化都只置脏标记，绘制合并到同一帧完成。
 * 之前每条引擎 info 都直接调 draw()，一秒几十次整盘重绘，动画帧就是这样被挤掉的。
 */
function requestDraw() {
  needsDraw = true;
  requestFrame();
}

// 单一帧循环：同时驱动走子动画与落点/选中标记，空闲时自动停止。
let lastMarkerDraw = 0;
function frame(now: number) {
  rafId = 0;
  // 拖动窗口期间暂停重绘：画面用上一帧的位图顶住（见 paintStretched），
  // 等尺寸静下来再按新比例重烘一次。以前这里照样整盘重绘，每帧都要重建底图与
  // 32 枚棋子，又叠加 canvas 换缓冲后的空白帧，就是「拖窗口时棋盘白一下再出现」。
  if (resizing) {
    needsDraw = true;
    return;
  }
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
  const animating = !!anim || hasAnimatedMarkers();
  // 只有标记在缓慢呼吸时，把重绘节流到约 30fps；走子动画保持满帧。
  if (!needsDraw && !anim && now - lastMarkerDraw < MARKER_FRAME_MS) {
    if (animating) rafId = requestAnimationFrame(frame);
    return;
  }
  if (needsDraw || animating) {
    needsDraw = false;
    lastMarkerDraw = now;
    draw();
  }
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
      requestDraw();
    } else {
      startMoveAnim(diff);
    }
  } else if (diff.kind === "bulk") {
    // 新局、回放跳转等：停在最终局面上，取消可能残存的旧动画。
    stopAnim();
    markerEpoch = props.lastStep && moveAnimOn() ? performance.now() : 0;
    requestDraw();
  } else {
    // 无棋盘变化（仅上一着标记等更新）：保持现有动画继续绘制。
    requestDraw();
  }
}

const MAX_SCALE = 2;

// —— 窗口尺寸提交：零空帧 + 拖动期拉伸过渡 ——
// 背景：canvas 一旦改 width/height，后备位图立刻被清空；以前的重绘又被 requestDraw
// 推迟到下一帧，于是每次尺寸变化都至少留一帧空白（浅色主题下就是「白一下」）。
// 现在的做法：
//   1) 拖动中只把「上一帧」拉伸成新尺寸贴上去，一次 drawImage，零重建、不空帧；
//   2) 尺寸静下来后（RESIZE_IDLE_MS）再按新比例重烘底图与棋子精灵，只烘一次；
//   3) 尺寸只变一次（进出摆棋、切换纯净模式）时直接同步重绘，不引入模糊过渡。
const RESIZE_IDLE_MS = 160;
let resizing = false;
let resizeIdleTimer = 0;
let liveFrame: HTMLCanvasElement | null = null;
let staging: HTMLCanvasElement | null = null;
let lastCssW = 0;
let lastCssH = 0;
// 当前画布内容是按哪个比例烘出来的：和 viewScale 不一致就说明该重烘了。
let texScale = 0;

/** 只在值真的变化时才写 CSS 变量：无条件写会让 .board-block 重新布局，
    触发它上面的 ResizeObserver 再回头调一次 fit()，一次拖动就变成多轮回声。 */
function setVarIfChanged(el: HTMLElement | null, name: string, value: string) {
  if (!el || !value) return;
  if (el.style.getPropertyValue(name) === value) return;
  el.style.setProperty(name, value);
}

/** 抓住当前画面的一份位图：拖动期间靠它拉伸填充，保证任何一帧都不是空白。 */
function captureLiveFrame() {
  const el = canvas.value;
  if (!el || !hasFrame || !el.width || !el.height) {
    liveFrame = null;
    return;
  }
  if (!liveFrame) liveFrame = document.createElement("canvas");
  if (liveFrame.width !== el.width) liveFrame.width = el.width;
  if (liveFrame.height !== el.height) liveFrame.height = el.height;
  const lf = liveFrame.getContext("2d");
  if (!lf) {
    liveFrame = null;
    return;
  }
  lf.setTransform(1, 0, 0, 1, 0, 0);
  lf.clearRect(0, 0, el.width, el.height);
  lf.drawImage(el, 0, 0);
}

/** 开始 / 续期一次尺寸变化：首次进入时抓一帧备用位图，静默 RESIZE_IDLE_MS 后收尾。 */
function beginResize(): boolean {
  const started = !resizing;
  if (started) {
    resizing = true;
    captureLiveFrame();
  }
  if (resizeIdleTimer) clearTimeout(resizeIdleTimer);
  resizeIdleTimer = window.setTimeout(endResize, RESIZE_IDLE_MS);
  return started;
}

/** 尺寸静下来：按新比例重烘底图与棋子，并重绘一帧完整画面。 */
function endResize() {
  resizeIdleTimer = 0;
  if (!resizing) return;
  resizing = false;
  if (texScale !== viewScale) {
    baseStamp = "";
    prunePieceSprites();
  }
  needsDraw = true;
  if (!rafId) requestFrame();
}

/** 只保留当前分辨率下的精灵：缓存键里带像素尺寸，缩放过程会留下旧尺寸的副本。 */
function prunePieceSprites() {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const px = Math.max(1, Math.round(spriteBox() * viewScale * dpr));
  for (const key of [...pieceSprites.keys()]) {
    const [, epoch, size] = key.split("|");
    if (Number(epoch) !== spriteEpoch || Number(size) !== px) pieceSprites.delete(key);
  }
}

/** 把上一帧拉伸到新像素尺寸：先画好暂存帧，再一次换缓冲并贴图，同一任务内完成。 */
function paintStretched(bw: number, bh: number) {
  const el = canvas.value;
  if (!el || !liveFrame) return;
  if (!staging) staging = document.createElement("canvas");
  if (staging.width !== bw) staging.width = bw;
  if (staging.height !== bh) staging.height = bh;
  const sctx = staging.getContext("2d");
  if (!sctx) return;
  sctx.setTransform(1, 0, 0, 1, 0, 0);
  sctx.clearRect(0, 0, bw, bh);
  sctx.imageSmoothingEnabled = true;
  sctx.drawImage(liveFrame, 0, 0, bw, bh);
  el.width = bw;
  el.height = bh;
  const c = el.getContext("2d");
  if (!c) return;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.drawImage(staging, 0, 0);
  // 换缓冲后上下文状态被重置，模块里的 ctx 重新指一次更稳妥。
  ctx = c;
}

/** 提交棋盘新尺寸：DOM（CSS 宽高 + 变量）与画布缓冲一起更新。 */
function commitViewSize(col: HTMLElement | null, scale: number) {
  const el = canvas.value;
  if (!el) return;
  const cssW = W * scale;
  const cssH = H * scale;
  // 亚像素抖动不提交：否则写进去的变量会让 .board-block 重新布局，
  // 布局一变 ResizeObserver 又回头调 fit()，来回几个 0.01px 就能把主线程钉死。
  if (Math.abs(cssW - lastCssW) >= 0.5 || Math.abs(cssH - lastCssH) >= 0.5) {
    lastCssW = cssW;
    lastCssH = cssH;
    const styleW = `${cssW.toFixed(2)}px`;
    const styleH = `${cssH.toFixed(2)}px`;
    el.style.width = styleW;
    el.style.height = styleH;
    // 棋盘实际尺寸同步给 CSS 变量：评估条取 --board-h 定高；
    // 导航条横跨“评估条 + 棋盘”两列，宽度自然等于两者之和。
    setVarIfChanged(col, "--board-w", styleW);
    setVarIfChanged(col, "--board-h", styleH);
  }

  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const bw = Math.round(lastCssW * dpr);
  const bh = Math.round(lastCssH * dpr);
  if (!(bw > 0) || !(bh > 0)) return;
  if (el.width === bw && el.height === bh) {
    // 缓冲尺寸没变（dpr 取整后同值）但比例变了：补一次重绘即可。
    if (texScale !== viewScale) requestDraw();
    return;
  }

  const started = beginResize();
  if (!started && liveFrame) {
    // 拖动中：只拉伸上一帧，一次 drawImage，不重建任何缓存。
    paintStretched(bw, bh);
  } else {
    // 单次尺寸变化 / 首次进入：直接按新尺寸同步重绘。同一任务内完成，
    // 浏览器不会把「已清空的缓冲」画出来，所以同样没有空帧。
    el.width = bw;
    el.height = bh;
    ctx = el.getContext("2d") ?? ctx;
    baseStamp = "";
    draw();
    // 拖动刚开始的那一步是重绘出来的，抓一份新位图给后面的拉伸用。
    if (resizing) captureLiveFrame();
  }
}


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
  commitViewSize(col, scale);
}

// 多个 ResizeObserver 会同时回调：统一合并到一帧里只量一次、只提交一次。
let fitRaf = 0;
function requestFit() {
  if (fitRaf) return;
  fitRaf = requestAnimationFrame(() => {
    fitRaf = 0;
    fit();
  });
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

// 起点小星：光斑 + 星点 + 外发光预渲染成一张小图，每帧只做缩放贴图。
// 之前每帧都要现开 shadowBlur 画这颗星，是把帧时间吃掉的隐蔽开销之一。
let sparkCanvas: HTMLCanvasElement | null = null;
let sparkStamp = "";

function ensureSpark(): HTMLCanvasElement | null {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const box = PIECE * 0.5;
  const px = Math.max(1, Math.round(box * viewScale * dpr));
  const stamp = `${px}`;
  if (!sparkCanvas) sparkCanvas = document.createElement("canvas");
  if (sparkCanvas.width !== px) sparkCanvas.width = px;
  if (sparkCanvas.height !== px) sparkCanvas.height = px;
  if (sparkStamp === stamp) return sparkCanvas;
  const sc = sparkCanvas.getContext("2d");
  if (!sc) return null;
  const k = px / box;
  sc.setTransform(1, 0, 0, 1, 0, 0);
  sc.clearRect(0, 0, px, px);
  sc.setTransform(k, 0, 0, k, px / 2, px / 2);

  const dot = sc.createRadialGradient(0, 0, 0, 0, 0, PIECE * 0.11);
  dot.addColorStop(0, `rgba(${HALO_WHITE}, 0.9)`);
  dot.addColorStop(0.45, `rgba(${HALO_WHITE}, 0.28)`);
  dot.addColorStop(1, `rgba(${HALO_WHITE}, 0)`);
  sc.fillStyle = dot;
  sc.beginPath();
  sc.arc(0, 0, PIECE * 0.11, 0, Math.PI * 2);
  sc.fill();

  const s = PIECE * 0.13;
  const w = s * 0.22;
  sc.shadowColor = `rgba(${HALO_WHITE}, 0.7)`;
  sc.shadowBlur = PIECE * 0.07;
  sc.fillStyle = `rgba(${HALO_WHITE}, 1)`;
  sc.beginPath();
  sc.moveTo(0, -s);
  sc.lineTo(w, -w);
  sc.lineTo(s, 0);
  sc.lineTo(w, w);
  sc.lineTo(0, s);
  sc.lineTo(-w, w);
  sc.lineTo(-s, 0);
  sc.lineTo(-w, -w);
  sc.closePath();
  sc.fill();
  sparkStamp = stamp;
  return sparkCanvas;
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

  const spark = ensureSpark();
  if (!spark) return;
  const box = PIECE * 0.5;
  c.save();
  c.translate(cx, cy);
  c.scale(twinkle, twinkle);
  c.drawImage(spark, -box / 2, -box / 2, box, box);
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
  baseStamp = "";
  requestDraw();
}

// 当前棋子存储值（""=默认皮肤，"skin:<id>"=棋子皮肤，"builtin:<id>"=内置材质，其余=自定义材质图）。
let pieceStored = "";
let pieceVisual: PieceVisual = { themeId: "loading", customImg: null, sprites: null, box: 1 };

/** 应用棋子皮肤：内置材质立即可画；皮肤贴图与自定义材质图需要先解码。 */
async function applyPieceSkin(stored: string) {
  pieceStored = (stored ?? "").trim();
  requestDraw();

  const want = pieceStored;
  const visual = await loadPieceVisual(want);
  // 加载期间若已切到别的棋子，丢弃过期结果。
  if (pieceStored !== want) return;
  pieceVisual = visual;
  // 换肤：棋子精灵与静态层全部失效，下一帧按新皮肤重建。
  spriteEpoch += 1;
  pieceSprites.clear();
  baseStamp = "";
  requestDraw();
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

/**
 * 静态层的指纹：任何会改变「底图 + 静止棋子」的东西都必须进这里，
 * 否则缓存会停在旧画面上（换局、选中、受威胁标记、尺寸变化…）。
 */
function staticStamp(): string {
  const el = canvas.value;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const threat =
    props.showThreat === false
      ? ""
      : (props.threatened ?? []).map((p) => `${p.x}${p.y}`).join(",");
  const sel = props.selected ? `${props.selected.x}${props.selected.y}` : "-";
  const to = anim ? `${anim.to.x}${anim.to.y}` : "-";
  return [
    el?.width ?? 0,
    el?.height ?? 0,
    viewScale.toFixed(3),
    dpr,
    spriteEpoch,
    props.flipped ? 1 : 0,
    props.mirrored ? 1 : 0,
    props.showCoords === false ? 0 : 1,
    props.rows.join("/"),
    sel,
    to,
    threat,
    // 红晕浓淡/粗细直接决定静态层里那一圈光，变了就得重建。
    haloFactor().toFixed(3),
    haloWidthT().toFixed(1)
  ].join("|");
}

/** 静态层：底图 + 全部静止棋子（含受威胁红晕）。只在指纹变化时重绘。 */
function ensureBase(): HTMLCanvasElement | null {
  const el = canvas.value;
  if (!el || !el.width || !el.height) return null;
  if (!baseCanvas) baseCanvas = document.createElement("canvas");
  if (baseCanvas.width !== el.width) baseCanvas.width = el.width;
  if (baseCanvas.height !== el.height) baseCanvas.height = el.height;
  const stamp = staticStamp();
  if (baseStamp === stamp) return baseCanvas;
  const b = baseCanvas.getContext("2d");
  if (!b) return null;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  b.setTransform(dpr * viewScale, 0, 0, dpr * viewScale, 0, 0);
  b.clearRect(0, 0, W, H);

  const bg = ensureBackground();
  if (bg) {
    b.save();
    b.imageSmoothingEnabled = true;
    b.imageSmoothingQuality = "high";
    b.drawImage(bg, 0, 0, W, H);
    b.restore();
  } else {
    paintBoard(b, {
      themeId: boardVisual.themeId,
      customImg: boardVisual.customImg,
      skin: boardVisual.skin,
      riverText: "RCHESS"
    });
  }
  drawStaticPieces(b);
  baseStamp = stamp;
  return baseCanvas;
}

// 棋盘底色：把纯棋盘背景缩成 8×8 取平均，抹掉格线与楚河字，
// 只留下这块棋盘的木纹主色，写进 --board-bg 供棋子盒等部件沿用同一主题色。
let bgAvgCanvas: HTMLCanvasElement | null = null;
/** 棋盘最外圈边框色：四边各取几点像素求均值（避开圆角与高光）。 */
function sampleFrameTone(bg: HTMLCanvasElement): string | null {
  try {
    const g = bg.getContext("2d", { willReadFrequently: true });
    if (!g) return null;
    const w = bg.width;
    const h = bg.height;
    // 贴在边框内侧几像素处采样，格线与纸面都还够不着
    const inset = Math.max(1, Math.round(Math.min(w, h) * 0.006));
    const pts: Array<[number, number]> = [];
    for (const f of [0.25, 0.5, 0.75]) {
      const yy = Math.round(h * f);
      const xx = Math.round(w * f);
      pts.push([inset, yy], [w - 1 - inset, yy], [xx, inset], [xx, h - 1 - inset]);
    }
    let r = 0;
    let gg = 0;
    let b = 0;
    let n = 0;
    for (const [x, y] of pts) {
      const d = g.getImageData(x, y, 1, 1).data;
      if (d[3] < 200) continue;
      r += d[0];
      gg += d[1];
      b += d[2];
      n++;
    }
    if (!n) return null;
    return `rgb(${Math.round(r / n)}, ${Math.round(gg / n)}, ${Math.round(b / n)})`;
  } catch {
    return null;
  }
}

function syncBoardBaseColor(bg: HTMLCanvasElement) {
  const host = canvas.value?.closest<HTMLElement>(".board-col");
  if (!host) return;
  // 最外圈边框色：评估条整条取它，跟棋盘木框连成一块，而不是棋盘中间的纸面色
  const frame = sampleFrameTone(bg);
  if (frame) host.style.setProperty("--board-frame", frame);
  else host.style.removeProperty("--board-frame");
  // 河界字色单独抛给外部（评估条中线用）：主题 / 皮肤 / 自定义底图一变就跟着变
  try {
    host.style.setProperty(
      "--board-river",
      riverTone({
        themeId: boardVisual.themeId,
        customImg: boardVisual.customImg,
        skin: boardVisual.skin,
        riverText: "RCHESS"
      })
    );
  } catch {
    host.style.removeProperty("--board-river");
  }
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

/** 精灵画布的逻辑边长：覆盖棋子本体 + 投影外沿，贴图时按这个边长居中绘制。 */
function spriteBox(): number {
  return PIECE * Math.max(1.3, (pieceVisual.box || 1.25) + 0.04);
}

/**
 * 取一枚棋子的预渲染精灵（按当前缩放与 dpr 分辨率）。
 * 缓存键带上皮肤版本与像素尺寸：换肤、改窗口尺寸时整组失效重建。
 */
function pieceSprite(ch: string): HTMLCanvasElement | null {
  const word = WORDS[ch];
  if (!word) return null;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const box = spriteBox();
  const px = Math.max(1, Math.round(box * viewScale * dpr));
  const key = `${ch}|${spriteEpoch}|${px}`;
  const cached = pieceSprites.get(key);
  if (cached) return cached;
  const cv = document.createElement("canvas");
  cv.width = px;
  cv.height = px;
  const o = cv.getContext("2d");
  if (!o) return null;
  const k = px / box;
  o.setTransform(k, 0, 0, k, px / 2, px / 2);
  drawPiece(o, 0, 0, ch >= "A" && ch <= "Z", word, ch);
  pieceSprites.set(key, cv);
  return cv;
}

/** 1:1 贴一枚棋子：动态层与静态层都走这里，省掉每帧的渐变与文字模糊。 */
function blitPiece(c: CanvasRenderingContext2D, x: number, y: number, ch: string) {
  const cv = pieceSprite(ch);
  if (!cv) return;
  const box = spriteBox();
  c.drawImage(cv, x - box / 2, y - box / 2, box, box);
}

/** 选中棋子的贴图绘制：直接贴精灵，再补一层“右下投影”，不再每帧重画棋子本体。 */
function drawRaisedPiece(
  c: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  ch: string,
  scale: number,
  shadowK: number
) {
  const box = spriteBox();
  const sprite = pieceSprite(ch);
  if (!sprite) return;

  c.save();
  c.translate(cx, cy);
  c.scale(scale, scale);
  // 光从左上打过来，影子落向右下；影子越重，抬得越高。
  c.shadowColor = `rgba(26, 13, 2, ${0.5 * shadowK})`;
  c.shadowBlur = PIECE * 0.13;
  c.shadowOffsetX = PIECE * 0.04;
  c.shadowOffsetY = PIECE * 0.1;
  c.drawImage(sprite, -box / 2, -box / 2, box, box);
  c.restore();
}

/**
 * 静态层：受威胁红晕 + 全部静止棋子。
 * 选中格与动画终点格留给动态层，避免同一枚棋子画两遍。
 */
function drawStaticPieces(c: CanvasRenderingContext2D) {
  const threatSet =
    props.showThreat === false
      ? null
      : new Set((props.threatened ?? []).map((p) => `${p.x},${p.y}`));
  const sel = props.selected;
  const animTo = anim ? anim.to : null;
  for (let row = 0; row < 10; row++) {
    const line = props.rows[row] ?? "";
    for (let col = 0; col < 9; col++) {
      const ch = line.charAt(col);
      if (!WORDS[ch]) continue;
      // 动画期间终点格由移动中的棋子负责绘制，跳过静止绘制避免重影。
      if (animTo && col === animTo.x && row === animTo.y) continue;
      // 选中的棋子要弹起缩放，交给动态层绘制。
      if (sel && col === sel.x && row === sel.y) continue;
      const x = POS + PIECE * viewX(col);
      const y = POS + PIECE * viewY(row);
      if (threatSet?.has(`${col},${row}`)) drawThreatGlow(c, x, y);
      blitPiece(c, x, y, ch);
    }
  }
}

/** 动态层：移动/被吃的棋子、选中棋子（抬起的接触阴影 + 放大贴图）。 */
function drawMovingPieces(
  c: CanvasRenderingContext2D,
  now: number,
  sel: { scale: number; lift: number } | null
) {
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
        blitPiece(
          c,
          POS + PIECE * viewX(anim.to.x),
          POS + PIECE * viewY(anim.to.y),
          anim.captured
        );
        c.restore();
      }
    }

    // 走子：纯平移（慢—快—慢），不做抬起/缩放，最后绘制保证压在最上层。
    const p = easeInOutCubic(t);
    const px = POS + PIECE * (viewX(anim.from.x) + (viewX(anim.to.x) - viewX(anim.from.x)) * p);
    const py = POS + PIECE * (viewY(anim.from.y) + (viewY(anim.to.y) - viewY(anim.from.y)) * p);
    blitPiece(c, px, py, anim.ch);
  }

  // 选中棋子：放大 + 抬起 + 右下投影，绘制在最上层。
  const selected = props.selected;
  if (sel && selected) {
    const selectedCh = (props.rows[selected.y] ?? "").charAt(selected.x);
    if (!WORDS[selectedCh]) return;
    const cx = POS + PIECE * viewX(selected.x);
    const cy = POS + PIECE * viewY(selected.y) - sel.lift;
    // 选择框样式不做抬起阴影；抬起样式保留原位接触阴影。
    const liftStyle = props.selectionStyle !== "box";
    const k = Math.max(0, Math.min(1, sel.lift / SEL_LIFT));
    if (liftStyle && k > 0.02) {
      // 原位留一小片压暗：棋子被拿起后，棋盘上仍有落点重心。
      const restY = POS + PIECE * viewY(selected.y) + PIECE * 0.03;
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
      blitPiece(c, 0, 0, selectedCh);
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

/* ---------------- 落点提示 ----------------
 *
 * 选中棋子后标出全部合法落点：空格用小圆点、吃子用贴合棋子外沿的细环，颜色沿用参考站的苔绿。
 * 走进去会被吃的落点分两种画法：
 * - 落点上有对方棋子：借用「受威胁」的暖红柔光，浓淡跟着设置里的光晕深浅/粗细一起变；
 * - 落点是空格：红环 + 中心红点，深红=亏子、淡红=交换。
 * 数据来自 props（后端算好），逻辑坐标存，翻转 / 镜像交给 viewX / viewY。
 */
const HINT_DOT = "146, 190, 105";
const HINT_RED = "206, 40, 44";
const HINT_FADE_MS = 120;

function drawHintDot(
  c: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  color: string,
  alpha: number
) {
  const r = PIECE * 0.085;
  c.save();
  c.globalAlpha *= alpha;
  c.beginPath();
  c.arc(cx, cy, r, 0, Math.PI * 2);
  c.fillStyle = `rgb(${color})`;
  c.fill();
  c.restore();
}

function drawHintRing(
  c: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  color: string,
  alpha: number
) {
  c.save();
  c.globalAlpha *= alpha;
  c.strokeStyle = `rgb(${color})`;
  c.lineWidth = Math.max(1.5, PIECE * 0.032);
  c.beginPath();
  c.arc(cx, cy, radius, 0, Math.PI * 2);
  c.stroke();
  c.restore();
}

function drawMoveHints(c: CanvasRenderingContext2D, now: number) {
  const list = props.moveHints ?? [];
  if (!list.length) return;
  const fade = hintEpoch ? easeOutQuad(Math.min(1, (now - hintEpoch) / HINT_FADE_MS)) : 1;
  for (const hint of list) {
    const cx = POS + PIECE * viewX(hint.x);
    const cy = POS + PIECE * viewY(hint.y);
    if (hint.capture) {
      // 落点上是对方棋子：一律用「受威胁」同款红晕，先晕后子，
      // 让光晕内缘压在这颗棋子下面，跟设置页预览、受威胁棋子完全一致。
      c.save();
      c.globalAlpha = fade;
      drawThreatGlow(c, cx, cy);
      c.restore();
      blitPiece(c, cx, cy, hint.capture);
      continue;
    }
    if (hint.danger > 0) {
      // 空格危险点：红环 + 中心红点，深红亏子、淡红交换
      const alpha = (hint.danger >= 2 ? 0.62 : 0.36) * fade;
      drawHintRing(c, cx, cy, PIECE * 0.3, HINT_RED, alpha);
      c.save();
      c.globalAlpha = alpha;
      c.beginPath();
      c.arc(cx, cy, PIECE * 0.11, 0, Math.PI * 2);
      c.fillStyle = `rgb(${HINT_RED})`;
      c.fill();
      c.restore();
      continue;
    }
    // 空的可走点
    drawHintDot(c, cx, cy, HINT_DOT, 0.5 * fade);
  }
}

function drawTips(c: CanvasRenderingContext2D) {
  const list = props.tips ?? [];
  if (!list.length) return;
  for (const tip of list) {
    const x1 = POS + PIECE * viewX(tip.from.x);
    const y1 = POS + PIECE * viewY(tip.from.y);
    const x2 = POS + PIECE * viewX(tip.to.x);
    const y2 = POS + PIECE * viewY(tip.to.y);
    drawMoveArrow(c, x1, y1, x2, y2, tip.rank === 1 ? TIP_FIRST : TIP_OTHER, String(tip.rank), 0.6);
  }
}

/* ---------------- 推演箭头（手绘） ----------------
 *
 * 按住棋盘拖一条箭头，用来手动演算一条变化线。要点：
 * 1. 箭头存的是逻辑格坐标，不是屏幕像素：翻棋盘 / 镜像 / 改尺寸都不用重算，会跟着一起翻；
 * 2. from == to 表示一个「框」标记（拖出去又拖回起点），只框这一格、不表示方向，也不参与编号；
 * 3. 走子优先：这一击本来会产生棋盘动作（格子有子 / 正选着子）就交给上层，不会被删箭头抢走。
 */

interface SketchArrow {
  from: CellPoint;
  to: CellPoint;
}

/** 已画好的推演线；顺序就是编号顺序 */
let sketchArrows: SketchArrow[] = [];

interface SketchDrag {
  id: number;
  from: CellPoint;
  /** 当前指针位置（绘制坐标系） */
  x: number;
  y: number;
  /** 吸附到的目标格；指针出界时为 null，用 x/y 当游离端点 */
  to: CellPoint | null;
  active: boolean;
  /** 是否离开过起点格：只有离开过，「拖回留框」才成立 */
  wentOut: boolean;
  startX: number;
  startY: number;
}

let sketchDrag: SketchDrag | null = null;
/** 画完箭头松手的那一下 click，不能再当成点选 */
let sketchClickSuppressed = false;

/** 拖过这个距离才算画箭头，否则仍按一次点击处理 */
const SKETCH_THRESHOLD = 5;
/** 最多留这么多条，再多就画成一团了 */
const SKETCH_MAX = 24;

/** 开关打开且不在摆棋时，拖动才画箭头 */
const sketchReady = computed(() => props.sketchArrows === true && !props.editing);

function sketchColor() {
  return SKETCH_COLORS[props.sketchColor ?? "orange"] ?? SKETCH_COLORS.orange;
}

function sketchScale() {
  return SKETCH_SCALES[props.sketchWidth ?? "normal"] ?? SKETCH_SCALES.normal;
}

/** 逻辑格 → 绘制坐标系里该格的中心 */
function cellCenter(cell: CellPoint): { x: number; y: number } {
  return { x: POS + PIECE * viewX(cell.x), y: POS + PIECE * viewY(cell.y) };
}

/** 屏幕坐标 → 绘制坐标 + 命中的逻辑格（棋盘外时 cell 为 null，用于「跟手」的游离端点） */
function viewPointAt(
  clientX: number,
  clientY: number
): { x: number; y: number; cell: CellPoint | null } | null {
  const el = canvas.value;
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const x = ((clientX - rect.left) * W) / rect.width;
  const y = ((clientY - rect.top) * H) / rect.height;
  const col = Math.floor((x - PADDING) / PIECE);
  const row = Math.floor((y - PADDING) / PIECE);
  const inside = col >= 0 && col <= 8 && row >= 0 && row <= 9;
  return { x, y, cell: inside ? { x: viewX(col), y: viewY(row) } : null };
}

function isSketchFrame(a: SketchArrow): boolean {
  return a.from.x === a.to.x && a.from.y === a.to.y;
}

/** 点到线段的距离：点箭头删一条时用 */
function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (!len2) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return Math.hypot(px - (x1 + dx * t), py - (y1 + dy * t));
}

/** 命中了哪一条（后画的优先），没有则 -1 */
function hitSketchArrow(vx: number, vy: number): number {
  for (let i = sketchArrows.length - 1; i >= 0; i -= 1) {
    const a = sketchArrows[i];
    const p1 = cellCenter(a.from);
    if (isSketchFrame(a)) {
      const half = PIECE * 0.45;
      if (Math.abs(vx - p1.x) <= half && Math.abs(vy - p1.y) <= half) return i;
      continue;
    }
    const p2 = cellCenter(a.to);
    if (distToSegment(vx, vy, p1.x, p1.y, p2.x, p2.y) <= Math.max(8, PIECE * 0.2)) return i;
  }
  return -1;
}

function findSketchIndex(from: CellPoint, to: CellPoint): number {
  return sketchArrows.findIndex(
    (a) =>
      a.from.x === from.x && a.from.y === from.y && a.to.x === to.x && a.to.y === to.y
  );
}

/**
 * 走子箭头：引擎提示箭头用的就是这一套笔触，推演箭头直接复用，
 * 两种箭头在棋盘上是同一种视觉语言，只靠颜色区分。
 * 形状是宽燕尾箭头，箭杆中点带一个圆形序号。
 */
function drawMoveArrow(
  c: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  label: string | null,
  alpha: number,
  scale = 1
) {
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (len < 1) return;
  const offY = (PIECE / 12.5) * scale;
  const offX = (PIECE / 4.5) * scale;
  const h = (PIECE / 6.5) * scale;
  const tail = -PIECE / 4;
  const rad = Math.atan2(y1 - y2, x1 - x2);
  const d = PIECE / 8 + len / 2;

  c.save();
  c.globalAlpha = alpha;
  c.translate(x1, y1);
  c.rotate(rad);
  c.fillStyle = color;
  c.beginPath();
  c.moveTo(tail, -offY);
  c.lineTo(-len + offX, -offY);
  c.lineTo(-len + offX + h / 2, -offY - h);
  c.lineTo(-len, 0);
  c.lineTo(-len + offX + h / 2, offY + h);
  c.lineTo(-len + offX, offY);
  c.lineTo(tail, offY);
  c.closePath();
  c.fill();
  // 中点圆盘：序号就写在这上面
  c.beginPath();
  c.arc(-d, 0, (PIECE / 6) * scale, 0, Math.PI * 2);
  c.fill();
  c.restore();

  if (label == null) return;
  const nx = x1 - d * Math.cos(rad);
  const ny = y1 - d * Math.sin(rad);
  c.save();
  c.globalAlpha = alpha;
  c.fillStyle = "#FFFFFF";
  c.font = `${(PIECE / 3.6) * scale}px "Microsoft YaHei UI", sans-serif`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillText(label, nx, ny);
  c.restore();
}

/** 「框」标记：只框这一格，线宽跟着粗细档走 */
function drawSketchFrameMark(
  c: CanvasRenderingContext2D,
  cell: CellPoint,
  scale: number,
  color: string
) {
  const p = cellCenter(cell);
  const half = PIECE * 0.4;
  c.save();
  c.strokeStyle = color;
  c.lineWidth = Math.max(1.5, (PIECE / 22) * scale);
  c.strokeRect(p.x - half, p.y - half, half * 2, half * 2);
  c.restore();
}

function drawSketch(c: CanvasRenderingContext2D) {
  if (!sketchReady.value) return;
  const drag = sketchDrag && sketchDrag.active ? sketchDrag : null;
  if (!sketchArrows.length && !drag) return;

  const color = sketchColor();
  const scale = sketchScale();

  // 框标记不参与编号
  for (const a of sketchArrows) {
    if (isSketchFrame(a)) drawSketchFrameMark(c, a.from, scale, color);
  }

  let n = 0;
  for (const a of sketchArrows) {
    if (isSketchFrame(a)) continue;
    n += 1;
    const p1 = cellCenter(a.from);
    const p2 = cellCenter(a.to);
    drawMoveArrow(c, p1.x, p1.y, p2.x, p2.y, color, String(n), 1, scale);
  }

  // 拖拽中的预览：终点在格上就吸附到格心，出界就跟手
  if (!drag) return;
  const p1 = cellCenter(drag.from);
  const sameCell = drag.to != null && drag.to.x === drag.from.x && drag.to.y === drag.from.y;
  if (sameCell && drag.wentOut) {
    drawSketchFrameMark(c, drag.from, scale, color);
    return;
  }
  if (sameCell) return;
  const p2 = drag.to ? cellCenter(drag.to) : { x: drag.x, y: drag.y };
  if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < PIECE * 0.18) return;
  // 落点已有同一条箭头时显示「×」：松手就是把它删掉
  const replacing = drag.to != null && findSketchIndex(drag.from, drag.to) >= 0;
  drawMoveArrow(c, p1.x, p1.y, p2.x, p2.y, color, replacing ? "×" : String(n + 1), 1, scale);
}

function toggleSketchArrow(from: CellPoint, to: CellPoint) {
  const i = findSketchIndex(from, to);
  if (i >= 0) {
    sketchArrows.splice(i, 1);
    return;
  }
  if (sketchArrows.length >= SKETCH_MAX) sketchArrows.shift();
  sketchArrows.push({ from: { ...from }, to: { ...to } });
}

function clearSketch() {
  if (!sketchArrows.length && !sketchDrag) return;
  sketchArrows = [];
  detachSketch();
  sketchDrag = null;
  requestDraw();
}

function detachSketch() {
  window.removeEventListener("pointermove", onSketchMove);
  window.removeEventListener("pointerup", onSketchUp, true);
  window.removeEventListener("pointercancel", onSketchCancel, true);
}

function beginSketch(e: PointerEvent) {
  const p = viewPointAt(e.clientX, e.clientY);
  if (!p || !p.cell) return;
  // 上一次若是在棋盘外松的手，浏览器不会补 click，这里把标志复位，免得多吞一次真正的点击
  sketchClickSuppressed = false;
  sketchDrag = {
    id: e.pointerId,
    from: p.cell,
    x: p.x,
    y: p.y,
    to: p.cell,
    active: false,
    wentOut: false,
    startX: e.clientX,
    startY: e.clientY
  };
  window.addEventListener("pointermove", onSketchMove);
  window.addEventListener("pointerup", onSketchUp, true);
  window.addEventListener("pointercancel", onSketchCancel, true);
}

function onSketchMove(e: PointerEvent) {
  const d = sketchDrag;
  if (!d || e.pointerId !== d.id) return;
  if (!d.active) {
    if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < SKETCH_THRESHOLD) return;
    d.active = true;
    try {
      canvas.value?.setPointerCapture(e.pointerId);
    } catch {
      // 个别环境不支持指针捕获，退化成 window 监听即可
    }
  }
  const p = viewPointAt(e.clientX, e.clientY);
  if (p) {
    d.x = p.x;
    d.y = p.y;
    d.to = p.cell;
    if (!p.cell || p.cell.x !== d.from.x || p.cell.y !== d.from.y) d.wentOut = true;
  }
  if (e.cancelable) e.preventDefault();
  requestDraw();
}

function onSketchUp(e: PointerEvent) {
  const d = sketchDrag;
  if (!d || e.pointerId !== d.id) return;
  detachSketch();
  sketchDrag = null;
  if (!d.active) {
    requestDraw();
    return;
  }
  // 这一下松手之后浏览器还会补一个 click，吞掉它，别被当成点选 / 走子
  sketchClickSuppressed = true;
  try {
    canvas.value?.releasePointerCapture(e.pointerId);
  } catch {
    // 没捕获成功就不用释放
  }
  const p = viewPointAt(e.clientX, e.clientY);
  const to = p?.cell ?? d.to;
  if (to && (to.x !== d.from.x || to.y !== d.from.y)) {
    toggleSketchArrow(d.from, to);
  } else if (to && d.wentOut) {
    // 拖出去又拖回起点：留一个框
    toggleSketchArrow(to, to);
  }
  requestDraw();
}

function onSketchCancel(e: PointerEvent) {
  if (sketchDrag && e.pointerId === sketchDrag.id) {
    detachSketch();
    sketchDrag = null;
    requestDraw();
  }
}

function consumeSketchClick(): boolean {
  const was = sketchClickSuppressed;
  sketchClickSuppressed = false;
  return was;
}

/** 拖动中按 Esc 放弃这一次，已经画好的箭头不动 */
function onSketchKey(e: KeyboardEvent) {
  if (e.key !== "Escape" || !sketchDrag) return;
  detachSketch();
  sketchDrag = null;
  requestDraw();
}

function draw() {
  if (!ctx) return;
  const now = performance.now();
  // 这里只控制装饰类动画是否「静止」（跟随系统减少动画）；走子是否滑动由 animateSpeed 决定。
  const reduce = !decorOn();
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr * viewScale, 0, 0, dpr * viewScale, 0, 0);
  ctx.globalAlpha = 1;

  // 静态层（底纹 + 静止棋子）走缓存，每帧只贴一次图，动态元素叠在上面。
  // 仍然先 clear：自定义底图可能带透明边，直接叠图会留下上一帧的残影。
  ctx.clearRect(0, 0, W, H);
  const base = ensureBase();
  if (base) ctx.drawImage(base, 0, 0, W, H);

  // 走子动画期间先不显示上一着标记，等棋子落下后再亮起。
  const showMoveMark = !anim && !!props.lastStep;

  const selected = props.selected;
  const selectedCh = selected ? (props.rows[selected.y] ?? "").charAt(selected.x) : "";
  const selBlocked = !!(anim && selected && selected.x === anim.to.x && selected.y === anim.to.y);
  const sel = selected && !selBlocked && WORDS[selectedCh] ? selectionVisual(now, reduce) : null;

  drawMovingPieces(ctx, now, sel);

  // 落点提示画在棋子之上：吃子环要压住棋子外沿才像“套住”，又要在箭头之下。
  drawMoveHints(ctx, now);

  // 拖拽中：光标所在格亮一圈，提示松手会落在哪里
  if (dragState.active && dragState.cell) drawDropTarget(ctx, dragState.cell);

  if (showMoveMark) drawLastMoveMarker(ctx, now, reduce);
  if (sel) drawSelectionHalo(ctx, now, sel, reduce);

  drawTips(ctx);
  drawReviewGlyph(ctx);
  drawSketch(ctx);
  drawCaptureBurst(ctx, now);
  hasFrame = true;
  texScale = viewScale;
}

/**
 * 复盘角标：落在棋子右上角的小圆徽章。
 * 只画文字符号（`!!`、`?`、`慢`…），不用彩色 emoji——canvas 里 emoji 的字体与基线
 * 在不同 WebView 上差异很大，会飘出圆外。白描边保证压在任何皮肤/底图上都能看清。
 */
function drawReviewGlyph(g: CanvasRenderingContext2D) {
  const glyph = props.glyph;
  if (!glyph) return;
  const cx = PADDING + PIECE * (viewX(glyph.x) + 0.5) + PIECE * 0.24;
  const cy = PADDING + PIECE * (viewY(glyph.y) + 0.5) - PIECE * 0.27;
  const radius = PIECE * 0.19;
  g.save();
  g.beginPath();
  g.arc(cx, cy, radius, 0, Math.PI * 2);
  g.fillStyle = GLYPH_COLORS[glyph.tone] ?? GLYPH_COLORS.good;
  g.fill();
  g.lineWidth = Math.max(1, PIECE * 0.025);
  g.strokeStyle = "rgba(255, 255, 255, 0.92)";
  g.stroke();
  const size = glyph.text.length > 1 ? PIECE * 0.19 : PIECE * 0.22;
  g.font = `700 ${size.toFixed(2)}px "Microsoft YaHei", "PingFang SC", sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = "#ffffff";
  g.fillText(glyph.text, cx, cy + PIECE * 0.008);
  g.restore();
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

/** 摆棋时按住棋盘上的棋子：拖过阈值就把它拿起来跟着光标走；其余时候拖动用来画推演箭头 */
function onPointerDown(e: PointerEvent) {
  if (!props.editing) {
    if (sketchReady.value && e.button === 0) beginSketch(e);
    return;
  }
  if (e.button !== 0) return;
  const cell = hitTestCell(e.clientX, e.clientY);
  if (!cell) return;
  const ch = (props.rows[cell.y] ?? "").charAt(cell.x);
  if (!WORDS[ch]) return;
  pressPiece(ch, "board", cell, e);
}

function onClick(e: MouseEvent) {
  // 刚从棋盘上拖过来的那一下，不能再当成普通点击（否则会又被“拿起”一次）
  if (consumeDragClick()) return;
  // 画完箭头松手的那一下同样要吞掉，否则会被当成一次点选
  if (consumeSketchClick()) return;
  const p = viewPointAt(e.clientX, e.clientY);
  if (!p || !p.cell) return;
  const cell = p.cell;
  // 走子优先：格上有子，或正选着子（点空白可能是落子 / 取消选中），都交给上层。
  // 只有这一击本来不产生棋盘动作时，才轮到删箭头 / 清空。
  const ch = (props.rows[cell.y] ?? "").charAt(cell.x);
  const boardActs = !!WORDS[ch] || props.selected != null;
  if (!boardActs && sketchReady.value && sketchArrows.length) {
    const hit = hitSketchArrow(p.x, p.y);
    if (hit >= 0) {
      sketchArrows.splice(hit, 1);
      requestDraw();
      return;
    }
    clearSketch();
    return;
  }
  emit("cellClick", cell.x, cell.y);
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
  // 推演箭头拖动中按 Esc 放弃这一笔
  window.addEventListener("keydown", onSketchKey);
  // 摆棋拖拽需要反向换算：把屏幕坐标交给棋盘来落格
  registerBoardHitTest(hitTestCell);
  ctx = el.getContext("2d");
  prevRows = props.rows.map((r) => r);
  requestDraw();
  const col = el.closest<HTMLElement>(".board-col");
  ro = new ResizeObserver(() => requestFit());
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
  dockRo = new ResizeObserver(() => requestFit());
  dockRo.observe(dock);
}

watch(
  () => props.editing,
  () => {
    // 棋子盒是随 props.editing 一起挂载 / 卸载的，等 DOM 更新后再量
    nextTick(() => {
      watchDock();
      requestFit();
    });
  }
);

// —— 推演箭头 ——
// 关掉开关、进摆棋、或者局面一变，之前那条推演线就不该留在棋盘上了。
watch(sketchReady, (on) => {
  if (!on) clearSketch();
  requestDraw();
});

watch(
  () => props.sketchArrows,
  () => requestDraw()
);

watch(
  () => props.rows,
  () => {
    if (sketchArrows.length || sketchDrag) clearSketch();
  },
  { deep: true }
);

// 换颜色 / 换粗细只影响观感，重画一帧就够
watch(
  () => [props.sketchColor, props.sketchWidth],
  () => requestDraw()
);

// 复盘角标：跳步或分析结果更新时重绘
watch(
  () => props.glyph,
  () => requestDraw(),
  { deep: true }
);

onBeforeUnmount(() => {
  canvas.value?.removeEventListener("contextmenu", onContextMenu);
  window.removeEventListener("keydown", onSketchKey);
  detachSketch();
  sketchDrag = null;
  unregisterBoardHitTest(hitTestCell);
  ro?.disconnect();
  ro = null;
  dockRo?.disconnect();
  dockRo = null;
  if (fitRaf) cancelAnimationFrame(fitRaf);
  fitRaf = 0;
  if (resizeIdleTimer) clearTimeout(resizeIdleTimer);
  resizeIdleTimer = 0;
  resizing = false;
  liveFrame = null;
  staging = null;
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
    requestFrame();
    requestDraw();
  },
  { deep: true }
);
watch(
  () => [props.flipped, props.tips, props.lastMoveMark, props.selectionStyle, props.showThreat, props.threatened, props.ringSpeed, props.showCoords, props.haloStrength, props.haloWidth],
  () => requestDraw(),
  { deep: true }
);
// 落点提示换了一批（换了选中的子 / 局面变了）：重新计淡入起点，下一帧从头亮起。
watch(
  () => props.moveHints,
  () => {
    hintEpoch = decorOn() && props.selected ? performance.now() : 0;
    requestDraw();
  },
  { deep: true }
);
// 动画速度切到「关」时，正在滑的棋子立刻落定，避免停在半路。
watch(
  () => props.animateSpeed,
  (cur) => {
    if (cur === "off") {
      stopAnim();
      markerEpoch = 0;
      requestDraw();
    }
  }
);
// 摆棋拖拽：落点提示随光标所在格变化重绘
watch(
  () => [dragState.active, dragState.cell?.x ?? -1, dragState.cell?.y ?? -1],
  () => requestDraw()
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
    :class="{ 'can-drag': editing, dragging: dragState.active, 'can-sketch': sketchReady }"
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
  /* 兜底底色：画布换缓冲的瞬间若有任何一帧还没画上去，露出的也是棋盘底色，
     而不是近白的页面背景（以前拖动窗口时那一下「白闪」就是这么来的）。 */
  background: var(--board-bg, #31513c);
  box-shadow: var(--board-shadow);
}

/* 摆棋时棋盘上的子能拖着换位置：按下去是「抓住」的手型 */
.board-canvas.can-drag {
  cursor: grab;
  touch-action: none;
}

/* 开启推演箭头后，拖动用来画箭头：十字光标，并禁止触屏把拖动当成滚动 */
.board-canvas.can-sketch {
  cursor: crosshair;
  touch-action: none;
}

.board-canvas.dragging {
  cursor: grabbing;
}
</style>
