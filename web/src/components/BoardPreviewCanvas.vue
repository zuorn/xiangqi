<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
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
import { ANIMATE_MS, useSettingsStore, type AnimateSpeed } from "../stores/settings";
import { useThemeStore } from "../stores/theme";

/**
 * 设置页「棋盘与棋子」顶部的迷你棋盘预览：
 * 只取棋盘中部横向条带（上排黑卒/马、河界品牌名、下排红兵/炮），
 * 不复刻整盘；底纹、格线与主棋盘共用 services/boardTheme 的绘制口径。
 */
const props = defineProps({
  boardSkin: { type: String, default: "" },
  pieceSkin: { type: String, default: "" },
  showPieces: { type: Boolean, default: true },
  /** cover=填满容器居中裁切（左侧大预览）；contain=整张条带完整放入（右侧小预览） */
  fit: { type: String, default: "cover" },
  /** 自定义裁剪条带（按行号计）；默认取黑卒行—红兵行这一整段 */
  band: { type: Object as () => { top: number; bottom: number } | undefined, default: undefined },
  /** 自定义演示棋子：[棋子字符, 列, 行]；默认使用内置排布 */
  previewPieces: {
    type: Array as () => Array<[string, number, number]>,
    default: undefined
  },
  /** 传入后开启往返移动演示，节奏跟随该动画速度档位 */
  animateSpeed: { type: String as () => AnimateSpeed, default: undefined },
  /** 河界文字；传空串不画（皮肤图的河界字是烘焙在图里的） */
  riverText: { type: String, default: "RCHESS" },
  /** 直角画布：整盘预览时去掉圆角，避免棋盘四角被切掉 */
  square: { type: Boolean, default: false }
});

const { PIECE, POS, W, H } = BOARD;

// 预览裁剪窗口：只显示中部这段（覆盖黑卒行、河界、红兵行）。
const DEFAULT_CROP_TOP = PIECE * 2.2;
const DEFAULT_CROP_BOTTOM = PIECE * 7.8;

/** 当前条带上下界（棋盘坐标 y）。 */
function cropTop(): number {
  return props.band ? POS + PIECE * props.band.top : DEFAULT_CROP_TOP;
}
function cropBottom(): number {
  return props.band ? POS + PIECE * props.band.bottom : DEFAULT_CROP_BOTTOM;
}
function cropH(): number {
  return cropBottom() - cropTop();
}

const WORDS: Record<string, string> = {
  r: "車", n: "馬", b: "象", a: "士", k: "將", c: "炮", p: "卒",
  R: "車", N: "馬", B: "相", A: "仕", K: "帥", C: "炮", P: "兵"
};

/** 演示棋子：[棋子字符, 列, 行]，参照参考站中部条带排布。 */
const PREVIEW_PIECES: Array<[string, number, number]> = [
  ["p", 0, 3], ["p", 2, 3], ["p", 4, 3], ["p", 6, 3], ["n", 7, 3], ["p", 8, 3],
  ["P", 0, 6], ["C", 1, 6], ["P", 2, 6], ["P", 4, 6], ["P", 6, 6], ["P", 8, 6]
];

function previewList(): Array<[string, number, number]> {
  return props.previewPieces ?? PREVIEW_PIECES;
}

// —— 往返移动演示（动画速度预览） ——
/** 演示往返的两个端点列号与行号。 */
const DEMO_ROUTE = { fromCol: 2, toCol: 6, row: 6 };
/** 每端停留时长（毫秒）。 */
const DEMO_PAUSE = 600;

/** 当前档位的走子时长；"off" 返回 0。 */
function demoDuration(): number {
  const s = props.animateSpeed ?? "normal";
  if (s === "off") return 0;
  return ANIMATE_MS[s];
}

function easeInOutCubic(k: number): number {
  return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
}

let rafId = 0;
let cycleStart = 0;

/** 计算演示棋子当前位置（棋盘逻辑坐标，已减去条带上界）；无演示模式返回 null。 */
function demoPiece(): { ch: string; x: number; y: number } | null {
  if (!props.animateSpeed) return null;
  const [ch, , row] = previewList()[0] ?? ["C", DEMO_ROUTE.fromCol, DEMO_ROUTE.row];
  const top = cropTop();
  const y = POS + PIECE * row - top;
  const dur = demoDuration();
  const { fromCol, toCol } = DEMO_ROUTE;

  if (dur === 0) {
    // 关闭动画：棋子静止在中点。
    const x = POS + PIECE * ((fromCol + toCol) / 2);
    return { ch, x, y };
  }

  const cycle = dur * 2 + DEMO_PAUSE * 2;
  const t = (performance.now() - cycleStart) % cycle;
  let k: number;
  let col: number;
  if (t < dur) {
    k = easeInOutCubic(t / dur);
    col = fromCol + (toCol - fromCol) * k;
  } else if (t < dur + DEMO_PAUSE) {
    col = toCol;
  } else if (t < dur + DEMO_PAUSE + dur) {
    k = easeInOutCubic((t - dur - DEMO_PAUSE) / dur);
    col = toCol - (toCol - fromCol) * k;
  } else {
    col = fromCol;
  }
  return { ch, x: POS + PIECE * col, y };
}

function stopLoop() {
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
}

function frame() {
  rafId = 0;
  draw();
  if (props.animateSpeed) rafId = requestAnimationFrame(frame);
}

function startLoop() {
  stopLoop();
  cycleStart = performance.now();
  if (!props.animateSpeed) {
    draw();
    return;
  }
  rafId = requestAnimationFrame(frame);
}

// —— 底纹 ——
let bgCanvas: HTMLCanvasElement | null = null;
let bgStamp = "";
let boardVisual: BoardVisual = { themeId: "loading", customImg: null, skin: null };

function invalidate() {
  bgStamp = "";
  draw();
}

async function applyBoardSkin(stored: string) {
  invalidate();
  const visual = await loadBoardVisual(stored);
  // 加载期间可能已切到别的棋盘，丢弃过期结果。
  if ((props.boardSkin ?? "").trim() !== (stored ?? "").trim()) return;
  boardVisual = visual;
  invalidate();
}

function ensureBackground(): HTMLCanvasElement | null {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const w = Math.round(W * dpr);
  const h = Math.round(H * dpr);
  const stamp = `${w}x${h}|${props.boardSkin ?? ""}`;
  if (!bgCanvas) bgCanvas = document.createElement("canvas");
  if (bgCanvas.width !== w) bgCanvas.width = w;
  if (bgCanvas.height !== h) bgCanvas.height = h;
  if (bgStamp === stamp) return bgCanvas;
  const b = bgCanvas.getContext("2d");
  if (!b) return null;
  b.setTransform(dpr, 0, 0, dpr, 0, 0);
  b.clearRect(0, 0, W, H);
  // 条带预览的河界位置显示产品名。
  paintBoard(b, {
    themeId: boardVisual.themeId,
    customImg: boardVisual.customImg,
    skin: boardVisual.skin,
    riverText: props.riverText
  });
  bgStamp = stamp;
  return bgCanvas;
}

// —— 棋子皮肤 ——
let pieceVisual: PieceVisual = { themeId: "loading", customImg: null, sprites: null, box: 1 };

async function applyPieceSkin(stored: string) {
  draw();
  const visual = await loadPieceVisual(stored);
  // 加载期间若已切到别的棋子，丢弃过期结果。
  if ((props.pieceSkin ?? "").trim() !== (stored ?? "").trim()) return;
  pieceVisual = visual;
  draw();
}

// —— 棋子 ——
function drawPiece(c: CanvasRenderingContext2D, x: number, y: number, ch: string) {
  drawPieceDisc(c, {
    themeId: pieceVisual.themeId,
    customImg: pieceVisual.customImg,
    bitmapImg: pieceVisual.sprites?.get(pieceSpriteKey(ch)) ?? null,
    bitmapBox: pieceVisual.box,
    isRed: ch >= "A" && ch <= "Z",
    word: WORDS[ch],
    x,
    y,
    size: PIECE
  });
}

const canvas = ref<HTMLCanvasElement | null>(null);
let ctx: CanvasRenderingContext2D | null = null;
let ro: ResizeObserver | null = null;

function draw() {
  if (!ctx) return;
  const dpr = window.devicePixelRatio || 1;
  // 容器 CSS 尺寸；画布按 cover 等比放大并居中，超出部分裁掉。
  const cw = canvas.value!.clientWidth;
  const chh = canvas.value!.clientHeight;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, chh);

  const top = cropTop();
  const h = cropH();
  const contain = props.fit === "contain";
  const scale = contain
    ? Math.min(cw / W, chh / h)
    : Math.max(cw / W, chh / h);
  const offX = (cw - W * scale) / 2;
  const offY = (chh - h * scale) / 2;
  ctx.save();
  ctx.translate(offX, offY);
  ctx.scale(scale, scale);

  // 先在完整坐标系里铺底，再裁出中部条带。
  const bg = ensureBackground();
  if (bg) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    // 离屏画布按 dpr 放大，源裁剪矩形需同步乘 dpr，避免背景与棋子错位。
    // 整盘预览时条带即整块画布，直接整张铺上，避免源矩形越界被截断。
    if (top <= 0.5 && h >= H - 0.5) {
      ctx.drawImage(bg, 0, 0, W * dpr, H * dpr, 0, 0, W, H);
    } else {
      ctx.drawImage(bg, 0, top * dpr, W * dpr, h * dpr, 0, 0, W, h);
    }
  } else {
    paintBoard(ctx, {
      themeId: boardVisual.themeId,
      customImg: boardVisual.customImg,
      skin: boardVisual.skin,
      riverText: props.riverText
    });
  }

  const demo = demoPiece();
  if (demo) {
    drawPiece(ctx, demo.x, demo.y, demo.ch);
  } else if (props.showPieces) {
    for (const [ch, col, row] of previewList()) {
      const x = POS + PIECE * col;
      const y = POS + PIECE * row - top;
      drawPiece(ctx, x, y, ch);
    }
  }
  ctx.restore();
}

function fit() {
  const el = canvas.value;
  if (!el) return;
  const parent = el.parentElement;
  if (!parent) return;
  const availW = parent.clientWidth;
  const availH = parent.clientHeight || availW;
  // 画布填满容器，按等比缩放并居中；cover 超出部分裁掉，contain 完整放入。
  el.style.width = `${availW}px`;
  el.style.height = `${availH}px`;
  const dpr = window.devicePixelRatio || 1;
  el.width = Math.round(availW * dpr);
  el.height = Math.round(availH * dpr);
  draw();
}

onMounted(async () => {
  const el = canvas.value;
  if (!el) return;
  ctx = el.getContext("2d");
  draw();
  ro = new ResizeObserver(fit);
  ro.observe(el.parentElement ?? el);
  fit();
  startLoop();
  void applyBoardSkin(props.boardSkin ?? "");
  void applyPieceSkin(props.pieceSkin ?? "");
});

onBeforeUnmount(() => {
  ro?.disconnect();
  ro = null;
  stopLoop();
});

watch(
  () => [props.band, props.previewPieces],
  () => draw(),
  { deep: true }
);

watch(
  () => props.animateSpeed,
  () => startLoop()
);

watch(
  () => props.boardSkin,
  (cur) => void applyBoardSkin(cur ?? "")
);

// 深色模式开关 / 明暗切换会改变「默认棋盘」的解析结果，需要重算底纹。
const skinPrefs = useSettingsStore();
const themeStore = useThemeStore();
watch(
  () => [themeStore.resolved, skinPrefs.skin.darkBoard],
  () => void applyBoardSkin(props.boardSkin ?? "")
);

watch(
  () => props.pieceSkin,
  (cur) => void applyPieceSkin(cur ?? "")
);
</script>

<template>
  <canvas ref="canvas" class="board-preview-canvas" :class="{ 'is-square': square }" />
</template>

<style scoped>
.board-preview-canvas {
  display: block;
  margin: 0 auto;
  border-radius: 10px;
  box-shadow: var(--board-shadow);
}
.board-preview-canvas.is-square {
  border-radius: 0;
}
</style>
