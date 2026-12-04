<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { convertFileSrc } from "@tauri-apps/api/core";
import { resolveResource } from "@tauri-apps/api/path";

/**
 * 设置页「棋盘与棋子」顶部的迷你棋盘预览：
 * 只取棋盘中部横向条带（上排黑卒/马、河界品牌名、下排红兵/炮），
 * 不复刻整盘；底纹、格线与主棋盘保持同一套风格。
 */
const props = defineProps({
  boardSkin: { type: String, default: "" },
  showPieces: { type: Boolean, default: true },
  /** cover=填满容器居中裁切（左侧大预览）；contain=整张条带完整放入（右侧小预览） */
  fit: { type: String, default: "cover" }
});

const PIECE = 72;
const PADDING = PIECE / 6;
const POS = PADDING + PIECE / 2;
const W = 2 * PADDING + PIECE * 9;
const H = 2 * PADDING + PIECE * 10;

// 预览裁剪窗口：只显示中部这段（覆盖黑卒行、河界、红兵行）。
const CROP_TOP = PIECE * 2.2;
const CROP_BOTTOM = PIECE * 7.8;
const CROP_H = CROP_BOTTOM - CROP_TOP;

const FACE_FONT = '"KaiTi", "STKaiti", "楷体", "Kaiti SC", "SimSun", "宋体", "Microsoft YaHei", serif';
const RED = "#a3261c";
const BLACK = "#17343a";
const LINE_COLOR = "#6f5a40";
const RIVER_COLOR = "#6b5537";

const PIECE_TYPES: Record<string, string> = {
  r: "chariot", n: "horse", b: "elephant", a: "advisor", k: "king", c: "cannon", p: "pawn"
};
const WORDS: Record<string, string> = {
  r: "車", n: "馬", b: "象", a: "士", k: "將", c: "炮", p: "卒",
  R: "車", N: "馬", B: "相", A: "仕", K: "帥", C: "炮", P: "兵"
};

/** 演示棋子：[棋子字符, 列, 行]，参照参考站中部条带排布。 */
const PREVIEW_PIECES: Array<[string, number, number]> = [
  ["p", 0, 3], ["p", 2, 3], ["p", 4, 3], ["p", 6, 3], ["n", 7, 3], ["p", 8, 3],
  ["P", 0, 6], ["C", 1, 6], ["P", 2, 6], ["P", 4, 6], ["P", 6, 6], ["P", 8, 6]
];

const pieceImgs = new Map<string, HTMLImageElement>();
const imgReady = new Map<string, Promise<void>>();

function pieceKey(ch: string): string {
  const type = PIECE_TYPES[ch.toLowerCase()];
  if (!type) return "";
  const side = ch >= "A" && ch <= "Z" ? "red" : "black";
  return `${side}_${type}`;
}

function loadImage(key: string): Promise<void> {
  if (imgReady.has(key)) return imgReady.get(key)!;
  const img = new Image();
  const p = new Promise<void>((resolve) => {
    img.onload = () => resolve();
    img.onerror = () => resolve();
  });
  const loadFrom = (src: string) =>
    new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error(src));
      img.src = src;
    });
  const task = (async () => {
    try {
      const path = await resolveResource(`images/${key}.png`);
      await loadFrom(convertFileSrc(path));
      pieceImgs.set(key, img);
    } catch {
      // 浏览器调试环境：新建图片对象回退到静态资源路径，避免复用已触发 onerror 的 img。
      const fallback = new Image();
      await new Promise<void>((res, rej) => {
        fallback.onload = () => res();
        fallback.onerror = () => rej(new Error("/images/" + key + ".png"));
        fallback.src = `/images/${key}.png`;
      });
      pieceImgs.set(key, fallback);
    }
  })();
  imgReady.set(key, task);
  return p;
}

// —— 底纹 ——
let bgCanvas: HTMLCanvasElement | null = null;
let bgStamp = "";
let skinImg: HTMLImageElement | null = null;
let skinSrc = "";

function loadSkin(src: string) {
  if (!src) {
    skinImg = null;
    skinSrc = "";
    invalidate();
    return;
  }
  const img = new Image();
  img.onload = () => {
    skinImg = img;
    skinSrc = src;
    invalidate();
  };
  img.onerror = () => {
    skinImg = null;
    skinSrc = "";
    invalidate();
  };
  img.src = src;
}

function invalidate() {
  bgStamp = "";
  draw();
}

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
  c.restore();
}

function drawBrandText(c: CanvasRenderingContext2D) {
  const size = PIECE * 0.58;
  c.save();
  c.font = `bold ${size}px ${FACE_FONT}`;
  c.fillStyle = RIVER_COLOR;
  c.globalAlpha = 0.95;
  c.textAlign = "center";
  c.textBaseline = "middle";
  const cy = POS + 4.5 * PIECE - CROP_TOP;
  c.fillText("RCHESS", W / 2, cy);
  c.restore();
}

function ensureBackground(): HTMLCanvasElement | null {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const w = Math.round(W * dpr);
  const h = Math.round(H * dpr);
  const stamp = `${w}x${h}|${skinSrc}`;
  if (!bgCanvas) bgCanvas = document.createElement("canvas");
  if (bgCanvas.width !== w) bgCanvas.width = w;
  if (bgCanvas.height !== h) bgCanvas.height = h;
  if (bgStamp === stamp) return bgCanvas;
  const b = bgCanvas.getContext("2d");
  if (!b) return null;
  b.setTransform(dpr, 0, 0, dpr, 0, 0);
  b.clearRect(0, 0, W, H);
  if (skinImg) {
    const iw = skinImg.naturalWidth;
    const ih = skinImg.naturalHeight;
    if (iw > 0 && ih > 0) {
      const scale = Math.max(W / iw, H / ih);
      const dw = iw * scale;
      const dh = ih * scale;
      b.drawImage(skinImg, (W - dw) / 2, (H - dh) / 2, dw, dh);
    }
  } else {
    drawWood(b);
  }
  drawBoardLines(b);
  bgStamp = stamp;
  return bgCanvas;
}

// —— 棋子 ——
function drawPiece(c: CanvasRenderingContext2D, x: number, y: number, ch: string) {
  const key = pieceKey(ch);
  const img = pieceImgs.get(key);
  const box = PIECE * 1.06;
  if (img) {
    c.drawImage(img, x - box / 2, y - box / 2, box, box);
    return;
  }
  const word = WORDS[ch];
  const isRed = ch >= "A" && ch <= "Z";
  const r = PIECE * 0.455;
  c.save();
  c.translate(x, y + PIECE * 0.05);
  c.scale(1, 0.92);
  const shadow = c.createRadialGradient(0, 0, r * 0.5, 0, 0, r * 1.18);
  shadow.addColorStop(0, "rgba(60,35,15,0.36)");
  shadow.addColorStop(0.7, "rgba(60,35,15,0.2)");
  shadow.addColorStop(1, "rgba(60,35,15,0)");
  c.fillStyle = shadow;
  c.beginPath();
  c.arc(0, 0, r * 1.18, 0, Math.PI * 2);
  c.fill();
  c.restore();

  const rim = c.createLinearGradient(x - r, y - r, x + r, y + r);
  rim.addColorStop(0, "#ffe9b8");
  rim.addColorStop(0.5, "#f2c97c");
  rim.addColorStop(1, "#c88f3e");
  c.fillStyle = rim;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = "rgba(146,99,44,0.45)";
  c.lineWidth = 1;
  c.beginPath();
  c.arc(x, y, r * 0.87, 0, Math.PI * 2);
  c.stroke();

  const fs = r * 1.18;
  c.save();
  c.font = `bold ${fs}px ${FACE_FONT}`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillStyle = isRed ? RED : BLACK;
  c.fillText(word, x, y + fs * 0.03);
  c.restore();
}

const canvas = ref<HTMLCanvasElement | null>(null);
let ctx: CanvasRenderingContext2D | null = null;
let ro: ResizeObserver | null = null;
let viewScale = 1;

function draw() {
  if (!ctx) return;
  const dpr = window.devicePixelRatio || 1;
  // 容器 CSS 尺寸；画布按 cover 等比放大并居中，超出部分裁掉。
  const cw = canvas.value!.clientWidth;
  const chh = canvas.value!.clientHeight;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, chh);

  const contain = props.fit === "contain";
  const scale = contain
    ? Math.min(cw / W, chh / CROP_H)
    : Math.max(cw / W, chh / CROP_H);
  const offX = (cw - W * scale) / 2;
  const offY = (chh - CROP_H * scale) / 2;
  ctx.save();
  ctx.translate(offX, offY);
  ctx.scale(scale, scale);

  // 先在完整坐标系里铺底，再裁出中部条带。
  const bg = ensureBackground();
  if (bg) {
    ctx.drawImage(bg, 0, CROP_TOP, W, CROP_H, 0, 0, W, CROP_H);
  } else {
    drawWood(ctx);
    drawBoardLines(ctx);
  }
  // 品牌名在条带坐标系内单独绘制，避免被裁剪/缩放挤出可见区域。
  drawBrandText(ctx);

  if (props.showPieces) {
    for (const [ch, col, row] of PREVIEW_PIECES) {
      const x = POS + PIECE * col;
      const y = POS + PIECE * row - CROP_TOP;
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
  viewScale =
    props.fit === "contain"
      ? Math.min(availW / W, availH / CROP_H)
      : Math.max(availW / W, availH / CROP_H);
  const dpr = window.devicePixelRatio || 1;
  el.width = Math.round(availW * dpr);
  el.height = Math.round(availH * dpr);
  draw();
}

async function resolveSkin(src: string): Promise<string> {
  if (!src) return "";
  if (src.startsWith("data:") || src.startsWith("http") || src.startsWith("asset:")) return src;
  try {
    const { exists } = await import("@tauri-apps/plugin-fs");
    if (await exists(src)) return convertFileSrc(src);
  } catch {
    /* 非 Tauri 环境 */
  }
  return "";
}

onMounted(async () => {
  const el = canvas.value;
  if (!el) return;
  ctx = el.getContext("2d");
  draw();
  ro = new ResizeObserver(fit);
  ro.observe(el.parentElement ?? el);
  fit();
  const keys = [...new Set(Object.values(PIECE_TYPES).flatMap((type) => [`red_${type}`, `black_${type}`]))];
  await Promise.all(keys.map((k) => loadImage(k)));
  draw();
  void resolveSkin(props.boardSkin ?? "").then((url) => loadSkin(url));
});

onBeforeUnmount(() => {
  ro?.disconnect();
  ro = null;
});

watch(
  () => props.boardSkin,
  (cur) => void resolveSkin(cur ?? "").then((url) => loadSkin(url))
);
</script>

<template>
  <canvas ref="canvas" class="board-preview-canvas" />
</template>

<style scoped>
.board-preview-canvas {
  display: block;
  margin: 0 auto;
  border-radius: 10px;
  box-shadow: var(--board-shadow);
}
</style>
