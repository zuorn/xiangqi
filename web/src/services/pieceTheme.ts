/**
 * 棋子主题系统：
 * - 默认沿用 resources/images 里的木质棋子贴图（画出即带字形，质量最好）；
 * - 内置多套材质棋子（红黑、白玉、青瓷、象牙、竹木、黑檀、墨玉、琥珀、霜银），
 *   圆面与文字全部程序化绘制，任意尺寸都清晰；其中“红黑”为双方分色漆面材质，
 *   红方朱漆、黑方墨漆，各配浅米色字；
 * - 也支持用户上传一张材质图：圆形裁切铺到棋子圆面上，文字仍由程序叠加，
 *   并按材质明暗自动切换红/黑墨色，深色材质不会出现“黑字看不见”。
 *
 * 主棋盘、设置页预览、主题缩略图统一走 drawPieceDisc，保证所见即所得。
 */

import { resolveResource } from "@tauri-apps/api/path";
import { convertFileSrc } from "@tauri-apps/api/core";
import { BOARD, FACE_FONT, sampleImageLuminance, type Ctx } from "./boardTheme";

/** 资源贴图的绘制盒（棋子贴图自带透明留白，盒子比圆面大一圈）。 */
export const PIECE_BOX_RATIO = 1.25;
/**
 * 可见圆面半径占一格的比例。
 * 默认贴图按 1.25×72 的盒画出来，实测不透明圆面直径≈65px（0.91 格）；
 * 这里取 0.445（直径≈0.89 格），比默认贴图再收一点点，
 * 让内置材质的棋子之间留出清晰缝隙，不会挤在一起。
 */
const RADIUS_RATIO = 0.445;
export const DEFAULT_PIECE_THEME_ID = "assets";

/** 单一阵营的漆面配色（红黑双色材质用）。 */
export interface PiecePalette {
  /** 外圈渐变：起点 → 中间 → 阴影侧 → 背光侧 */
  rim: [string, string, string, string];
  /** 圆面径向渐变：圆心 → 中段 → 边缘 */
  face: [string, string, string];
  ring: string;
  highlight: string;
  /** 这一侧的文字墨色 */
  ink: string;
  glyphShadow: string;
  /** 圆面与凸起边框之间的暗色分界（漆面凸边用），不填则不画 */
  bevel?: string;
  /** 漆面高光（左上柔光）的起始色，不填则不画 */
  sheen?: string;
  /** 字号相对圆面半径的倍数，不填按 1.14 */
  glyphScale?: number;
}

export interface PieceTheme {
  id: string;
  name: string;
  group: string;
  /** 外圈渐变：起点 → 中间 → 阴影侧 → 背光侧 */
  rim: [string, string, string, string];
  /** 圆面径向渐变：圆心 → 中段 → 边缘 */
  face: [string, string, string];
  ring: string;
  highlight: string;
  inkRed: string;
  inkBlack: string;
  /** 文字淡影，浅色材质用白影、深色材质用黑影 */
  glyphShadow: string;
  /** 红黑分色材质：两侧各一套配色，优先于上面的公共字段 */
  sides?: { red: PiecePalette; black: PiecePalette };
}

export const PIECE_THEMES: PieceTheme[] = [
  {
    id: "assets",
    name: "经典木质",
    group: "木质",
    rim: ["#ffe9b8", "#e8bf7a", "#c68f45", "#9a6328"],
    face: ["#fffaf0", "#f7e6c4", "#ebd09b"],
    ring: "rgba(146,99,44,0.45)",
    highlight: "rgba(255,255,255,0.65)",
    inkRed: "#a3261c",
    inkBlack: "#17343a",
    glyphShadow: "rgba(120,84,40,0.22)"
  },
  {
    id: "rubylac",
    name: "红黑",
    group: "漆木",
    rim: ["#d0402f", "#a8180f", "#7d0d08", "#4f0604"],
    face: ["#c02a1e", "#a0140d", "#7a0c07"],
    ring: "rgba(255,215,185,0.24)",
    highlight: "rgba(255,200,170,0.5)",
    inkRed: "#f6e7cb",
    inkBlack: "#f5e9d4",
    glyphShadow: "rgba(30,0,0,0.42)",
    // 红黑双方各自上漆：红面刻浅米字，黑面刻浅米字，对应参考图。
    sides: {
      red: {
        rim: ["#e04a37", "#b81a10", "#8a0d07", "#560604"],
        face: ["#c92b20", "#a8150e", "#770b06"],
        ring: "rgba(255,214,182,0.26)",
        highlight: "rgba(255,206,174,0.55)",
        ink: "#f7e8cc",
        glyphShadow: "rgba(40,0,0,0.42)",
        bevel: "rgba(58,0,0,0.32)",
        sheen: "rgba(255,205,180,0.26)",
        glyphScale: 1.2
      },
      black: {
        rim: ["#5d5a56", "#3b3734", "#262220", "#141211"],
        face: ["#342f2c", "#211e1c", "#131110"],
        ring: "rgba(224,216,202,0.22)",
        highlight: "rgba(255,232,200,0.34)",
        ink: "#f2e6ce",
        glyphShadow: "rgba(0,0,0,0.55)",
        bevel: "rgba(0,0,0,0.4)",
        sheen: "rgba(255,232,200,0.18)",
        glyphScale: 1.2
      }
    }
  },
  {
    id: "jade",
    name: "白玉",
    group: "玉石",
    rim: ["#fffdf7", "#e6e1d3", "#c9c1ad", "#a89e88"],
    face: ["#ffffff", "#f7faf8", "#e5efe9"],
    ring: "rgba(118,138,124,0.38)",
    highlight: "rgba(255,255,255,0.9)",
    inkRed: "#b02a20",
    inkBlack: "#2b3a35",
    glyphShadow: "rgba(150,165,155,0.35)"
  },
  {
    id: "celadon",
    name: "青瓷",
    group: "玉石",
    rim: ["#f8fffa", "#cfded4", "#9fb6a8", "#7c9285"],
    face: ["#f3fbf6", "#dcefe4", "#bed9cb"],
    ring: "rgba(88,120,104,0.42)",
    highlight: "rgba(255,255,255,0.72)",
    inkRed: "#a93226",
    inkBlack: "#22423a",
    glyphShadow: "rgba(120,150,135,0.3)"
  },
  {
    id: "ivory",
    name: "象牙",
    group: "牙骨",
    rim: ["#ffefc2", "#e7c98d", "#c39d5c", "#997538"],
    face: ["#fffdf4", "#f9efd8", "#eeddba"],
    ring: "rgba(150,110,60,0.42)",
    highlight: "rgba(255,255,255,0.7)",
    inkRed: "#a3261c",
    inkBlack: "#3a2c1c",
    glyphShadow: "rgba(140,105,55,0.25)"
  },
  {
    id: "bamboo",
    name: "竹木",
    group: "木质",
    rim: ["#e3eccb", "#bccb97", "#95a872", "#728552"],
    face: ["#f7fbe8", "#e5eed2", "#cbdbaf"],
    ring: "rgba(108,124,78,0.42)",
    highlight: "rgba(255,255,240,0.6)",
    inkRed: "#9c2b1e",
    inkBlack: "#3c4a2c",
    glyphShadow: "rgba(120,140,90,0.3)"
  },
  {
    id: "ebony",
    name: "黑檀",
    group: "深色",
    rim: ["#a8834f", "#7c5b33", "#55391d", "#33210f"],
    face: ["#5c4739", "#41302a", "#2a1f1b"],
    ring: "rgba(232,203,155,0.32)",
    highlight: "rgba(255,230,190,0.32)",
    inkRed: "#f0a97e",
    inkBlack: "#efe3cc",
    glyphShadow: "rgba(0,0,0,0.45)"
  },
  {
    id: "obsidian",
    name: "墨玉",
    group: "深色",
    rim: ["#cdd6e2", "#9aa5b4", "#6d7784", "#4a525c"],
    face: ["#4e5661", "#353c46", "#23272e"],
    ring: "rgba(200,215,235,0.28)",
    highlight: "rgba(220,235,255,0.28)",
    inkRed: "#f5a08c",
    inkBlack: "#e9eef7",
    glyphShadow: "rgba(0,0,0,0.5)"
  },
  {
    id: "amber",
    name: "琥珀",
    group: "玉石",
    rim: ["#ffd98e", "#e2a44c", "#b4762a", "#8a5218"],
    face: ["#ffe9b5", "#f6c266", "#de992f"],
    ring: "rgba(140,90,30,0.45)",
    highlight: "rgba(255,250,220,0.65)",
    inkRed: "#8c2b12",
    inkBlack: "#3b2a12",
    glyphShadow: "rgba(255,235,180,0.5)"
  },
  {
    id: "steel",
    name: "霜银",
    group: "金属",
    rim: ["#f4f7fa", "#c7d0d8", "#96a2ac", "#6d7883"],
    face: ["#ffffff", "#eef1f4", "#d1d7dd"],
    ring: "rgba(90,105,120,0.42)",
    highlight: "rgba(255,255,255,0.85)",
    inkRed: "#b03028",
    inkBlack: "#1f3440",
    glyphShadow: "rgba(150,165,180,0.4)"
  }
];

const THEME_BY_ID = new Map(PIECE_THEMES.map((t) => [t.id, t]));

function themeOf(id: string): PieceTheme {
  return THEME_BY_ID.get(id) ?? THEME_BY_ID.get(DEFAULT_PIECE_THEME_ID)!;
}

/** 供设置页显示当前棋子材质名称。 */
export function pieceThemeById(id: string): PieceTheme | undefined {
  return THEME_BY_ID.get(id);
}

export interface PieceStyle {
  /** 主题 id；自定义材质图时为 "custom" */
  themeId: string;
  /** 自定义材质图存储值（路径 / data URL），内置主题为空串 */
  customSrc: string;
}

/**
 * 解析存储的棋子皮肤值：
 * - ""                     → 默认木质贴图
 * - "builtin:<id>"         → 指定内置材质
 * - 其余（路径 / data URL）→ 用户自定义材质图
 */
export function pieceStyleOf(stored: string | undefined | null): PieceStyle {
  const value = (stored ?? "").trim();
  if (!value) return { themeId: DEFAULT_PIECE_THEME_ID, customSrc: "" };
  if (value.startsWith("builtin:")) {
    const id = value.slice("builtin:".length);
    return { themeId: THEME_BY_ID.has(id) ? id : DEFAULT_PIECE_THEME_ID, customSrc: "" };
  }
  return { themeId: "custom", customSrc: value };
}

/** 生成内置棋子主题的存储值。 */
export function pieceValue(id: string): string {
  return `builtin:${id}`;
}

export function isCustomPiece(stored: string | undefined | null): boolean {
  return pieceStyleOf(stored).customSrc !== "";
}

/* ---------------- 绘制 ---------------- */

export interface PieceDrawOptions {
  themeId: string;
  /** 自定义材质图；仅 themeId === "custom" 时生效 */
  customImg?: HTMLImageElement | null;
  /** 默认木质贴图；themeId === "assets" 时优先使用 */
  assetImg?: HTMLImageElement | null;
  isRed: boolean;
  /** 棋子汉字（車/馬/帥…） */
  word: string;
  x: number;
  y: number;
  /** 一格的尺寸，默认 72 */
  size?: number;
}

/** 画一枚棋子：阴影 → 外圈 → 圆面 → 内圈 → 高光 → 文字。 */
export function drawPieceDisc(c: Ctx, o: PieceDrawOptions) {
  const size = o.size ?? BOARD.PIECE;
  const r = size * RADIUS_RATIO;

  // 默认木质：直接用带字形的高清贴图，质量最好。
  if (o.themeId === DEFAULT_PIECE_THEME_ID && o.assetImg && o.assetImg.naturalWidth > 0) {
    const box = size * PIECE_BOX_RATIO;
    c.drawImage(o.assetImg, o.x - box / 2, o.y - box / 2, box, box);
    return;
  }

  const theme = themeOf(o.themeId);
  const useImage = o.themeId === "custom" && !!o.customImg && o.customImg.naturalWidth > 0;
  const dark = useImage ? sampleImageLuminance(o.customImg!) < 0.5 : theme.group === "深色";
  const inkRed = dark ? "#f2b184" : theme.inkRed;
  const inkBlack = dark ? "#efe4cd" : theme.inkBlack;

  // 红黑分色材质：按阵营取各自的漆面配色，其余材质沿用公共字段。
  const side = theme.sides ? (o.isRed ? theme.sides.red : theme.sides.black) : null;
  const rimStops = side ? side.rim : theme.rim;
  const faceStops = side ? side.face : theme.face;
  const ringColor = side ? side.ring : theme.ring;
  const highlightColor = side ? side.highlight : theme.highlight;
  const glyphShadow = side ? side.glyphShadow : theme.glyphShadow;
  const inkColor = side ? side.ink : o.isRed ? inkRed : inkBlack;
  const bevel = side?.bevel ?? "";
  const glyphScale = side?.glyphScale ?? 1.14;

  // 投影：向右下偏移的柔和椭圆，让棋子“立”在棋盘上。
  c.save();
  c.translate(o.x + size * 0.04, o.y + size * 0.06);
  c.scale(1, 0.92);
  const shadow = c.createRadialGradient(0, 0, r * 0.5, 0, 0, r * 1.18);
  shadow.addColorStop(0, "rgba(50,30,12,0.4)");
  shadow.addColorStop(0.7, "rgba(50,30,12,0.24)");
  shadow.addColorStop(1, "rgba(50,30,12,0)");
  c.fillStyle = shadow;
  c.beginPath();
  c.arc(0, 0, r * 1.18, 0, Math.PI * 2);
  c.fill();
  c.restore();

  // 外圈（金属/石料厚度感）。
  const rim = c.createLinearGradient(o.x - r, o.y - r, o.x + r, o.y + r);
  rim.addColorStop(0, rimStops[0]);
  rim.addColorStop(0.35, rimStops[1]);
  rim.addColorStop(0.72, rimStops[2]);
  rim.addColorStop(1, rimStops[3]);
  c.fillStyle = rim;
  c.beginPath();
  c.arc(o.x, o.y, r, 0, Math.PI * 2);
  c.fill();

  // 圆面。
  if (useImage) {
    const img = o.customImg!;
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    const scale = Math.max((r * 2) / iw, (r * 2) / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    c.save();
    c.beginPath();
    c.arc(o.x, o.y, r * 0.875, 0, Math.PI * 2);
    c.clip();
    c.drawImage(img, o.x - dw / 2, o.y - dh / 2, dw, dh);
    // 压一层内阴影，避免照片材质显得“贴上去”一样平。
    const depth = c.createRadialGradient(o.x, o.y, r * 0.35, o.x, o.y, r * 0.9);
    depth.addColorStop(0, "rgba(0,0,0,0)");
    depth.addColorStop(1, "rgba(0,0,0,0.18)");
    c.fillStyle = depth;
    c.fillRect(o.x - r, o.y - r, r * 2, r * 2);
    c.restore();
  } else {
    const face = c.createRadialGradient(
      o.x - r * 0.28,
      o.y - r * 0.32,
      r * 0.08,
      o.x,
      o.y,
      r * 0.92
    );
    face.addColorStop(0, faceStops[0]);
    face.addColorStop(0.55, faceStops[1]);
    face.addColorStop(1, faceStops[2]);
    c.fillStyle = face;
    c.beginPath();
    c.arc(o.x, o.y, r * 0.875, 0, Math.PI * 2);
    c.fill();

    // 漆面柔光：左上角一片淡淡的高光，做出上漆后的反光。
    if (side?.sheen) {
      c.save();
      c.beginPath();
      c.arc(o.x, o.y, r * 0.875, 0, Math.PI * 2);
      c.clip();
      const glow = c.createRadialGradient(
        o.x - r * 0.28,
        o.y - r * 0.3,
        0,
        o.x - r * 0.28,
        o.y - r * 0.3,
        r * 0.72
      );
      glow.addColorStop(0, side.sheen);
      glow.addColorStop(0.55, side.sheen.replace(/[\d.]+\)$/, "0.06)"));
      glow.addColorStop(1, "rgba(255,255,255,0)");
      c.fillStyle = glow;
      c.fillRect(o.x - r, o.y - r, r * 2, r * 2);
      c.restore();
    }
  }

  // 内圈刻线。
  c.strokeStyle = ringColor;
  c.lineWidth = 1;
  c.beginPath();
  c.arc(o.x, o.y, r * 0.875, 0, Math.PI * 2);
  c.stroke();

  // 漆面凸边：圆面与边框之间压一道暗线，做出“凹槽”的厚度。
  if (bevel) {
    c.save();
    c.strokeStyle = bevel;
    c.lineWidth = r * 0.032;
    c.beginPath();
    c.arc(o.x, o.y, r * 0.875, 0, Math.PI * 2);
    c.stroke();
    c.restore();
  }

  // 左上高光弧。
  c.save();
  c.strokeStyle = highlightColor;
  c.lineWidth = 1.6;
  c.beginPath();
  c.arc(o.x, o.y, r * 0.94, Math.PI * 1.08, Math.PI * 1.72);
  c.stroke();
  c.restore();

  // 文字：用柔和的投影托底，深色材质上也能看清除，且不会出现重影。
  const fs = r * glyphScale;
  c.save();
  c.font = `bold ${fs}px ${FACE_FONT}`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.shadowColor = glyphShadow;
  c.shadowBlur = r * 0.09;
  c.shadowOffsetX = r * 0.02;
  c.shadowOffsetY = r * 0.035;
  c.fillStyle = inkColor;
  c.fillText(o.word, o.x, o.y + fs * 0.03);
  c.restore();
}

/* ---------------- 图片加载 ---------------- */

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/** 加载默认棋子贴图（如 "red_king"），Tauri 走 resource，浏览器走 /images。 */
export async function loadPieceAsset(key: string): Promise<HTMLImageElement | null> {
  try {
    const path = await resolveResource(`images/${key}.png`);
    const img = await loadImage(convertFileSrc(path));
    if (img) return img;
  } catch {
    /* 浏览器调试环境忽略 */
  }
  return loadImage(`/images/${key}.png`);
}

/** 把自定义棋子材质图（本地路径 / data URL / asset URL）解成可绘制的 Image。 */
export async function resolvePieceImage(
  stored: string | undefined | null
): Promise<HTMLImageElement | null> {
  const style = pieceStyleOf(stored);
  if (!style.customSrc) return null;
  let url = style.customSrc;
  if (!(url.startsWith("data:") || url.startsWith("http") || url.startsWith("asset:"))) {
    try {
      const { exists } = await import("@tauri-apps/plugin-fs");
      if (!(await exists(url))) return null;
      url = convertFileSrc(url);
    } catch {
      return null;
    }
  }
  return loadImage(url);
}
