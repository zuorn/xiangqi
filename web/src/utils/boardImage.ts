/**
 * 棋盘快照绘制：不依赖主棋盘组件的动画/选中态，按给定局面在离屏 canvas 上重绘，
 * 供「保存/分享」弹窗里的图片导出、动图帧与网页棋谱预览复用。
 *
 * 绘制风格（木纹底、格线、棋子圆形/贴图）与 ChessBoardCanvas 保持一致；
 * 这里只画静态局面，不含提示箭头、选中光晕与走子动画。
 */

import { convertFileSrc } from "@tauri-apps/api/core";
import { resolveResource } from "@tauri-apps/api/path";
import type { CellPoint, StepPair } from "../stores/game";

const PIECE = 72;
const PADDING = PIECE / 6;
const POS = PADDING + PIECE / 2;
const W = 2 * PADDING + PIECE * 9;
const H = 2 * PADDING + PIECE * 10;

const RED = "#a3261c";
const BLACK = "#17343a";
const LINE_COLOR = "#6f5a40";
const RIVER_COLOR = "#6b5537";
const FACE_FONT =
  '"KaiTi", "STKaiti", "楷体", "Kaiti SC", "SimSun", "宋体", "Microsoft YaHei", serif';

const WORDS: Record<string, string> = {
  r: "車", n: "馬", b: "象", a: "士", k: "將", c: "炮", p: "卒",
  R: "車", N: "馬", B: "相", A: "仕", K: "帥", C: "炮", P: "兵"
};

const PIECE_TYPES: Record<string, string> = {
  r: "chariot", n: "horse", b: "elephant", a: "advisor", k: "king", c: "cannon", p: "pawn"
};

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
  const task = (async () => {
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
      try {
        await loadFrom(`/images/${key}.png`);
        pieceImgs.set(key, img);
      } catch {
        // 资源缺失时回退到程序化绘制棋子
      }
    }
  })();
  imgReady.set(key, task);
  return task;
}

/** 确保棋子贴图加载完成；浏览器调试或资源缺失时静默降级。 */
export async function ensurePieceImages(): Promise<void> {
  const keys = [...new Set(Object.values(PIECE_TYPES).flatMap((type) => [`red_${type}`, `black_${type}`]))];
  await Promise.all(keys.map((k) => loadImage(k).catch(() => undefined)));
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

function drawPiece(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  isRed: boolean,
  word: string,
  key: string
) {
  const img = pieceImgs.get(key);
  if (img) {
    const box = PIECE * 1.25;
    c.drawImage(img, x - box / 2, y - box / 2, box, box);
    return;
  }

  const r = PIECE * 0.455;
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

  const rim = c.createLinearGradient(x - r, y - r, x + r, y + r);
  rim.addColorStop(0, "#ffe9b8");
  rim.addColorStop(0.35, "#e8bf7a");
  rim.addColorStop(0.7, "#c68f45");
  rim.addColorStop(1, "#9a6328");
  c.fillStyle = rim;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();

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

  const fs = r * 1.18;
  c.save();
  c.font = `bold ${fs}px ${FACE_FONT}`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillStyle = isRed ? RED : BLACK;
  c.fillText(word, x, y + fs * 0.03);
  c.restore();
}

export interface BoardSnapshotOptions {
  rows: string[];
  lastStep?: StepPair | null;
  flipped?: boolean;
  /** 输出像素倍率，1 为基准 432×480；2 为高清图。 */
  scale?: number;
}

/** 在离屏 canvas 上绘制静态局面，返回 canvas（可再 toDataURL / toBlob）。 */
export function renderBoardSnapshot(opts: BoardSnapshotOptions): HTMLCanvasElement {
  const scale = opts.scale ?? 2;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(W * scale);
  canvas.height = Math.round(H * scale);
  const c = canvas.getContext("2d")!;
  c.setTransform(scale, 0, 0, scale, 0, 0);

  drawWood(c);
  drawBoardLines(c);
  drawCenterText(c);

  const viewX = (x: number) => (opts.flipped ? 8 - x : x);
  const viewY = (y: number) => (opts.flipped ? 9 - y : y);

  for (let row = 0; row < 10; row++) {
    const line = opts.rows[row] ?? "";
    for (let col = 0; col < 9; col++) {
      const ch = line.charAt(col);
      const word = WORDS[ch];
      if (!word) continue;
      drawPiece(c, POS + PIECE * viewX(col), POS + PIECE * viewY(row), ch >= "A" && ch <= "Z", word, pieceKey(ch));
    }
  }

  // 最近一步：起点/终点浅色圆点标记。
  const last = opts.lastStep;
  if (last) {
    c.save();
    c.fillStyle = "rgba(200, 64, 47, 0.55)";
    const dot = (p: CellPoint) => {
      c.beginPath();
      c.arc(POS + PIECE * viewX(p.x), POS + PIECE * viewY(p.y), PIECE * 0.16, 0, Math.PI * 2);
      c.fill();
    };
    dot(last.from);
    dot(last.to);
    c.restore();
  }
  return canvas;
}

/** 导出当前局面为 PNG data URL（高清 2x）。 */
export function boardSnapshotDataUrl(opts: BoardSnapshotOptions): string {
  return renderBoardSnapshot({ ...opts, scale: opts.scale ?? 2 }).toDataURL("image/png");
}
