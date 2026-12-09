/**
 * 棋盘主题系统：
 * - 棋盘皮肤（resources/skins/board/<hash>/board.webp）：整张图自带格线与河界字，
 *   按清单里的网格坐标把图缩放到「一格 = 72px」的坐标系，只贴图、不再画线；
 * - 仍然保留十几套程序化棋盘（不依赖图片，任意分辨率都清晰）；
 * - 仍然支持用户上传自定义棋盘图片，并按底图明暗自动选格线颜色；
 * - 主棋盘、设置页预览、主题缩略图共用这里的几何常量与绘制口径，
 *   避免三处各画一套导致风格不一致。
 */

import { convertFileSrc } from "@tauri-apps/api/core";
import { useSettingsStore } from "../stores/settings";
import { useThemeStore } from "../stores/theme";
import {
  boardSkinById,
  loadBoardSkinImage,
  type BoardGrid,
  type BoardSkin
} from "./skins";

/** 皮肤查询统一从 skins 服务走，组件不必同时 import 两个模块。 */
export { boardSkinById, BOARD_SKINS, DEFAULT_BOARD_SKIN_ID } from "./skins";

export type Ctx = CanvasRenderingContext2D;

/**
 * 棋盘基准坐标（72px 一格），所有绘制都在这个坐标系里进行。
 * PADDING 是格线到画布外沿的留白：棋子直径 0.89 格，会伸进留白 0.445 格，
 * 所以这里留 40px（约 0.56 格），让棋子之外还剩一条约 8px 的净空，
 * 线路编号就贴在这条净空里，既不压到棋子，也不会贴着最外圈的边框。
 */
export const BOARD = {
  PIECE: 72,
  PADDING: 12,
  POS: 48,
  W: 2 * 12 + 72 * 9,
  H: 2 * 12 + 72 * 10
} as const;

const PIECE = BOARD.PIECE;
const POS = BOARD.POS;
const W = BOARD.W;
const H = BOARD.H;

export interface BoardTheme {
  id: string;
  name: string;
  /** 分组，用于设置页画廊的排序提示 */
  group: string;
  /** 格线 / 九宫斜线 / 星位颜色 */
  line: string;
  /** 河界字（楚河漢界）颜色 */
  river: string;
  lineAlpha: number;
  /** 该主题下推荐的自定义底图上文字颜色（深色底用浅字） */
  paint: (c: Ctx) => void;
}

/* ---------------- 通用绘制辅助 ---------------- */

function gradient(
  c: Ctx,
  stops: Array<[number, string]>,
  x0 = 0,
  y0 = 0,
  x1 = W,
  y1 = H
) {
  const g = c.createLinearGradient(x0, y0, x1, y1);
  for (const [p, color] of stops) g.addColorStop(p, color);
  return g;
}

function fillBase(c: Ctx, stops: Array<[number, string]>, angle = "diag") {
  const box: [number, number, number, number] =
    angle === "diag" ? [0, 0, W, H] : angle === "h" ? [0, 0, W, 0] : [0, 0, 0, H];
  c.fillStyle = gradient(c, stops, box[0], box[1], box[2], box[3]);
  c.fillRect(0, 0, W, H);
}

function glow(c: Ctx, cx: number, cy: number, radius: number, color: string) {
  const g = c.createRadialGradient(cx, cy, 0, cx, cy, radius);
  g.addColorStop(0, color);
  g.addColorStop(1, "rgba(255,250,235,0)");
  c.fillStyle = g;
  c.fillRect(0, 0, W, H);
}

/** 确定性伪随机，保证每次重绘的木纹完全一致（否则切换主题时会闪）。 */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

interface GrainOptions {
  color: string;
  count: number;
  alphaMin: number;
  alphaMax: number;
  widthMin?: number;
  widthMax?: number;
  ampMin?: number;
  ampMax?: number;
  vertical?: boolean;
  seed?: number;
}

/** 木纹 / 纤维 / 细流纹：沿长边起伏的细线簇。 */
function grain(c: Ctx, o: GrainOptions) {
  const r = rng(o.seed ?? 987654321);
  const ampMin = o.ampMin ?? 1.5;
  const ampMax = o.ampMax ?? 6.5;
  const wMin = o.widthMin ?? 0.5;
  const wMax = o.widthMax ?? 1.9;
  c.save();
  c.lineCap = "round";
  for (let i = 0; i < o.count; i++) {
    const along = r() * (o.vertical ? W : H);
    const amp = ampMin + r() * (ampMax - ampMin);
    const f1 = 0.004 + r() * 0.01;
    const f2 = 0.02 + r() * 0.03;
    const ph = r() * Math.PI * 2;
    const alpha = o.alphaMin + r() * (o.alphaMax - o.alphaMin);
    c.strokeStyle = o.color;
    c.globalAlpha = alpha;
    c.lineWidth = wMin + r() * (wMax - wMin);
    c.beginPath();
    if (o.vertical) {
      for (let y = -20; y <= H + 20; y += 9) {
        const xx = along + Math.sin(y * f1 + ph) * amp + Math.sin(y * f2 + ph * 1.7) * amp * 0.35;
        if (y === -20) c.moveTo(xx, y);
        else c.lineTo(xx, y);
      }
    } else {
      for (let x = -20; x <= W + 20; x += 9) {
        const yy = along + Math.sin(x * f1 + ph) * amp + Math.sin(x * f2 + ph * 1.7) * amp * 0.35;
        if (x === -20) c.moveTo(x, yy);
        else c.lineTo(x, yy);
      }
    }
    c.stroke();
  }
  c.restore();
}

/** 纸纤维 / 石粒：随机短碎点。 */
function speckle(c: Ctx, color: string, count: number, alphaMin: number, alphaMax: number, seed = 20240101) {
  const r = rng(seed);
  c.save();
  for (let i = 0; i < count; i++) {
    const x = r() * W;
    const y = r() * H;
    const len = 1 + r() * 5;
    c.globalAlpha = alphaMin + r() * (alphaMax - alphaMin);
    c.strokeStyle = color;
    c.lineWidth = 0.4 + r() * 0.9;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x + len, y + (r() - 0.5) * 2);
    c.stroke();
  }
  c.restore();
}

/** 边框：渐变木框 + 内圈高光/暗线，与参考站棋盘一致的三层观感。 */
function frame(
  c: Ctx,
  stops: Array<[number, string]>,
  width = 10,
  highlight = "rgba(255,238,200,0.7)",
  shadow = "rgba(92,56,22,0.35)"
) {
  c.fillStyle = gradient(c, stops, 0, 0, W, H);
  c.fillRect(0, 0, W, width);
  c.fillRect(0, H - width, W, width);
  c.fillRect(0, 0, width, H);
  c.fillRect(W - width, 0, width, H);
  c.strokeStyle = highlight;
  c.lineWidth = 1.4;
  c.strokeRect(width + 0.7, width + 0.7, W - 2 * width - 1.4, H - 2 * width - 1.4);
  c.strokeStyle = shadow;
  c.lineWidth = 1;
  c.strokeRect(width + 2.2, width + 2.2, W - 2 * width - 4.4, H - 2 * width - 4.4);
}

/* ---------------- 内置棋盘 ---------------- */

export const BOARD_THEMES: BoardTheme[] = [
  {
    id: "walnut",
    name: "胡桃木",
    group: "木纹",
    line: "#5b4329",
    river: "#553d25",
    lineAlpha: 0.85,
    paint(c) {
      fillBase(c, [
        [0, "#e8c99f"],
        [0.45, "#d3a977"],
        [1, "#bd8d5b"]
      ]);
      glow(c, W * 0.5, H * 0.3, H * 0.85, "rgba(255,244,222,0.3)");
      grain(c, { color: "rgba(116,72,34,1)", count: 140, alphaMin: 0.02, alphaMax: 0.07, seed: 741852963 });
      frame(c, [
        [0, "#a97a45"],
        [0.5, "#8a5f30"],
        [1, "#684322"]
      ]);
    }
  },
  {
    id: "mahogany",
    name: "朱檀木",
    group: "木纹",
    line: "#6a3925",
    river: "#653520",
    lineAlpha: 0.85,
    paint(c) {
      fillBase(c, [
        [0, "#f0cdb2"],
        [0.45, "#d99d79"],
        [1, "#bf7752"]
      ]);
      glow(c, W * 0.45, H * 0.32, H * 0.8, "rgba(255,238,222,0.32)");
      grain(c, { color: "rgba(137,64,36,1)", count: 120, alphaMin: 0.02, alphaMax: 0.065, seed: 314159265 });
      frame(c, [
        [0, "#b2755a"],
        [0.5, "#8d5038"],
        [1, "#653220"]
      ]);
    }
  },
  {
    id: "rosewood",
    name: "紫檀木",
    group: "木纹",
    line: "#4d2f38",
    river: "#472b33",
    lineAlpha: 0.85,
    paint(c) {
      fillBase(c, [
        [0, "#dcb8bc"],
        [0.45, "#b5878e"],
        [1, "#8d6169"]
      ]);
      glow(c, W * 0.48, H * 0.32, H * 0.82, "rgba(255,236,238,0.26)");
      grain(c, { color: "rgba(94,48,58,1)", count: 120, alphaMin: 0.02, alphaMax: 0.07, seed: 271828 });
      frame(c, [
        [0, "#7f555d"],
        [0.5, "#61404a"],
        [1, "#432b33"]
      ]);
    }
  },
  {
    id: "ebony",
    name: "黑檀木",
    group: "深色",
    line: "#e6d7bf",
    river: "#dcb87c",
    lineAlpha: 0.62,
    paint(c) {
      fillBase(c, [
        [0, "#5c4736"],
        [0.5, "#463428"],
        [1, "#32241a"]
      ]);
      glow(c, W * 0.45, H * 0.3, H * 0.85, "rgba(255,214,160,0.12)");
      grain(c, { color: "rgba(198,158,110,1)", count: 90, alphaMin: 0.02, alphaMax: 0.07, seed: 159753468 });
      grain(c, { color: "rgba(10,6,3,1)", count: 60, alphaMin: 0.05, alphaMax: 0.12, seed: 951753 });
      frame(c, [
        [0, "#7d6142"],
        [0.5, "#5c4530"],
        [1, "#3a2a1c"]
      ]);
    }
  },
  {
    id: "bamboo",
    name: "青竹",
    group: "青绿",
    line: "#4a6a3a",
    river: "#456536",
    lineAlpha: 0.8,
    paint(c) {
      fillBase(c, [
        [0, "#eaf2d2"],
        [0.45, "#d1e1b0"],
        [1, "#b7ce8e"]
      ]);
      glow(c, W * 0.5, H * 0.25, H * 0.9, "rgba(255,255,240,0.35)");
      grain(c, {
        color: "rgba(86,118,56,1)",
        count: 90,
        alphaMin: 0.02,
        alphaMax: 0.06,
        vertical: true,
        ampMin: 1,
        ampMax: 3.5,
        seed: 246810
      });
      // 竹节：几道横向浅痕
      const r = rng(13579);
      c.save();
      for (let i = 0; i < 9; i++) {
        const y = r() * H;
        c.globalAlpha = 0.05 + r() * 0.06;
        c.strokeStyle = "rgba(70,100,44,1)";
        c.lineWidth = 1.6 + r() * 1.4;
        c.beginPath();
        c.moveTo(0, y);
        c.lineTo(W, y + (r() - 0.5) * 8);
        c.stroke();
      }
      c.restore();
      frame(c, [
        [0, "#aac383"],
        [0.5, "#85a45f"],
        [1, "#62804a"]
      ]);
    }
  },
  {
    id: "jade",
    name: "青玉",
    group: "青绿",
    line: "#3f6152",
    river: "#3b5c4d",
    lineAlpha: 0.8,
    paint(c) {
      fillBase(c, [
        [0, "#e8f4ec"],
        [0.45, "#cde4d7"],
        [1, "#b2d0c2"]
      ]);
      glow(c, W * 0.36, H * 0.28, H * 0.95, "rgba(255,255,255,0.4)");
      grain(c, {
        color: "rgba(58,110,88,1)",
        count: 80,
        alphaMin: 0.015,
        alphaMax: 0.055,
        ampMin: 1,
        ampMax: 4,
        seed: 112233
      });
      frame(c, [
        [0, "#b9cfc3"],
        [0.5, "#93b2a3"],
        [1, "#6f8d7e"]
      ], 8);
    }
  },
  {
    id: "marble",
    name: "云石",
    group: "素雅",
    line: "#4a463d",
    river: "#453f36",
    lineAlpha: 0.78,
    paint(c) {
      fillBase(c, [
        [0, "#f8f5ef"],
        [0.45, "#ebe6dc"],
        [1, "#d9d3c7"]
      ]);
      glow(c, W * 0.55, H * 0.4, H * 0.9, "rgba(255,255,255,0.45)");
      grain(c, {
        color: "rgba(92,90,82,1)",
        count: 70,
        alphaMin: 0.015,
        alphaMax: 0.055,
        ampMin: 3,
        ampMax: 11,
        seed: 556677
      });
      grain(c, {
        color: "rgba(255,255,255,1)",
        count: 40,
        alphaMin: 0.1,
        alphaMax: 0.3,
        ampMin: 2,
        ampMax: 7,
        seed: 889900
      });
      frame(c, [
        [0, "#d0c8b8"],
        [0.5, "#b3a894"],
        [1, "#968a76"]
      ], 8);
    }
  },
  {
    id: "paper",
    name: "宣纸",
    group: "素雅",
    line: "#7a6647",
    river: "#6b5638",
    lineAlpha: 0.72,
    paint(c) {
      fillBase(c, [
        [0, "#fdf8ec"],
        [0.5, "#f7efdd"],
        [1, "#efe4cd"]
      ]);
      glow(c, W * 0.4, H * 0.25, H, "rgba(255,255,255,0.35)");
      speckle(c, "rgba(122,96,60,1)", 300, 0.015, 0.06);
      grain(c, { color: "rgba(150,124,84,1)", count: 40, alphaMin: 0.01, alphaMax: 0.04, seed: 424242 });
    }
  },
  {
    id: "ivory",
    name: "象牙",
    group: "素雅",
    line: "#8a7454",
    river: "#7d6748",
    lineAlpha: 0.7,
    paint(c) {
      fillBase(c, [
        [0, "#fffdf8"],
        [0.5, "#fbf3e2"],
        [1, "#f1e5cd"]
      ]);
      glow(c, W * 0.5, H * 0.3, H, "rgba(255,255,255,0.5)");
      speckle(c, "rgba(160,130,90,1)", 140, 0.01, 0.035, 998877);
    }
  },
  {
    id: "sakura",
    name: "樱粉",
    group: "素雅",
    line: "#8a5c66",
    river: "#7f545e",
    lineAlpha: 0.74,
    paint(c) {
      fillBase(c, [
        [0, "#fdf2f3"],
        [0.5, "#f9e3e7"],
        [1, "#f2d3d9"]
      ]);
      glow(c, W * 0.42, H * 0.26, H, "rgba(255,255,255,0.45)");
      speckle(c, "rgba(196,120,138,1)", 160, 0.012, 0.05, 771122);
    }
  },
  {
    id: "ink",
    name: "黛墨",
    group: "素雅",
    line: "#33454f",
    river: "#2f4048",
    lineAlpha: 0.8,
    paint(c) {
      fillBase(c, [
        [0, "#eef1f4"],
        [0.45, "#dde3e8"],
        [1, "#c3cdd4"]
      ]);
      // 水墨云头：几团极淡的墨晕
      const r = rng(606060);
      c.save();
      for (let i = 0; i < 6; i++) {
        const x = r() * W;
        const y = r() * H;
        const rad = H * (0.15 + r() * 0.3);
        const g = c.createRadialGradient(x, y, 0, x, y, rad);
        g.addColorStop(0, `rgba(54,82,102,${0.05 + r() * 0.05})`);
        g.addColorStop(1, "rgba(54,82,102,0)");
        c.fillStyle = g;
        c.fillRect(0, 0, W, H);
      }
      c.restore();
      grain(c, { color: "rgba(70,95,115,1)", count: 60, alphaMin: 0.015, alphaMax: 0.05, seed: 121212 });
    }
  },
  {
    id: "moss",
    name: "苔绿",
    group: "深色",
    line: "#dbeacf",
    river: "#d7e4b6",
    lineAlpha: 0.6,
    paint(c) {
      fillBase(c, [
        [0, "#37513f"],
        [0.5, "#284030"],
        [1, "#1b2e23"]
      ]);
      glow(c, W * 0.5, H * 0.3, H * 0.85, "rgba(170,220,180,0.12)");
      grain(c, {
        color: "rgba(156,196,150,1)",
        count: 70,
        alphaMin: 0.02,
        alphaMax: 0.07,
        seed: 908172
      });
      frame(c, [
        [0, "#4d6955"],
        [0.5, "#374d3e"],
        [1, "#232f27"]
      ]);
    }
  },
  {
    id: "lagoon",
    name: "湖蓝",
    group: "素雅",
    line: "#2f5f74",
    river: "#2a5669",
    lineAlpha: 0.78,
    paint(c) {
      fillBase(c, [
        [0, "#e6f3f9"],
        [0.45, "#cbe5f0"],
        [1, "#b3d4e3"]
      ]);
      glow(c, W * 0.4, H * 0.24, H * 0.95, "rgba(255,255,255,0.4)");
      grain(c, {
        color: "rgba(46,105,132,1)",
        count: 60,
        alphaMin: 0.012,
        alphaMax: 0.045,
        seed: 512512
      });
      frame(c, [
        [0, "#aacbd9"],
        [0.5, "#88b1c4"],
        [1, "#6a95aa"]
      ], 8);
    }
  },
  {
    id: "slate",
    name: "墨玉",
    group: "深色",
    line: "#e6dcc6",
    river: "#e8c989",
    lineAlpha: 0.6,
    paint(c) {
      fillBase(c, [
        [0, "#474a50"],
        [0.5, "#34373b"],
        [1, "#232629"]
      ]);
      glow(c, W * 0.5, H * 0.3, H * 0.8, "rgba(200,215,235,0.12)");
      speckle(c, "rgba(235,240,248,1)", 160, 0.03, 0.11, 556699);
      frame(c, [
        [0, "#6e7175"],
        [0.5, "#4c4f53"],
        [1, "#2e3134"]
      ]);
    }
  },
  {
    id: "ocean",
    name: "藏青",
    group: "深色",
    line: "#cfe0f6",
    river: "#a9c6f0",
    lineAlpha: 0.62,
    paint(c) {
      fillBase(c, [
        [0, "#27374f"],
        [0.5, "#1b2a41"],
        [1, "#131e30"]
      ]);
      glow(c, W * 0.45, H * 0.28, H * 0.9, "rgba(150,200,255,0.14)");
      grain(c, {
        color: "rgba(110,165,225,1)",
        count: 60,
        alphaMin: 0.02,
        alphaMax: 0.07,
        seed: 334455
      });
      frame(c, [
        [0, "#3d5271"],
        [0.5, "#2b3c56"],
        [1, "#1a2638"]
      ]);
    }
  }
];

const THEME_BY_ID = new Map(BOARD_THEMES.map((t) => [t.id, t]));

/** 默认棋盘（浅色）：内置胡桃木。 */
export const DEFAULT_BOARD_THEME_ID = "walnut";
/** 深色模式下的默认棋盘：内置黑檀木。 */
export const DARK_BOARD_THEME_ID = "ebony";

/**
 * 未选择具体棋盘时的默认主题：
 * 开启「深色模式用夜间棋盘」且当前是深色 → 黑檀木；否则 → 胡桃木。
 * 读取的是响应式 store，放进 computed 里可自动跟随主题切换。
 */
export function defaultBoardThemeId(): string {
  const prefs = useSettingsStore();
  const theme = useThemeStore();
  return prefs.skin.darkBoard && theme.resolved === "dark"
    ? DARK_BOARD_THEME_ID
    : DEFAULT_BOARD_THEME_ID;
}

/** 自定义底图的兜底主题：明暗决定文字颜色。 */
const CUSTOM_LIGHT: Pick<BoardTheme, "line" | "river" | "lineAlpha"> = {
  line: "#6f5a40",
  river: "#6b5537",
  lineAlpha: 0.8
};
const CUSTOM_DARK: Pick<BoardTheme, "line" | "river" | "lineAlpha"> = {
  line: "#f2e9d6",
  river: "#f0dfb4",
  lineAlpha: 0.6
};

export interface BoardStyle {
  /** 主题 id；棋盘皮肤为 "skin"，自定义图片为 "custom"，其余为内置程序化主题 id */
  themeId: string;
  /** 自定义图片存储值（路径 / asset URL / data URL），其余为空串 */
  customSrc: string;
  /** 棋盘皮肤 id（resources/skins/board 下的文件夹名），非皮肤为空串 */
  skinId: string;
}

/**
 * 解析存储的棋盘皮肤值：
 * - ""                     → 默认棋盘（内置胡桃木）
 * - "skin:<id>"            → resources/skins/board/<id> 下的棋盘皮肤
 * - "builtin:<id>"         → 程序化内置主题
 * - 其余（路径 / data URL）→ 用户自定义底图
 */
export function boardStyleOf(stored: string | undefined | null): BoardStyle {
  const value = (stored ?? "").trim();
  if (!value) {
    return { themeId: defaultBoardThemeId(), customSrc: "", skinId: "" };
  }
  if (value.startsWith("skin:")) {
    const id = value.slice("skin:".length);
    if (boardSkinById(id)) return { themeId: "skin", customSrc: "", skinId: id };
    return { themeId: DEFAULT_BOARD_THEME_ID, customSrc: "", skinId: "" };
  }
  if (value.startsWith("builtin:")) {
    const id = value.slice("builtin:".length);
    return { themeId: THEME_BY_ID.has(id) ? id : DEFAULT_BOARD_THEME_ID, customSrc: "", skinId: "" };
  }
  return { themeId: "custom", customSrc: value, skinId: "" };
}

/** 生成内置主题的存储值。 */
export function themeValue(id: string): string {
  return `builtin:${id}`;
}

/** 生成棋盘皮肤的存储值。 */
export function boardSkinValue(id: string): string {
  return `skin:${id}`;
}

export function boardThemeById(id: string): BoardTheme | undefined {
  return THEME_BY_ID.get(id);
}

/* ---------------- 绘制 ---------------- */

function drawStars(c: Ctx, x: number, y: number, style: string, color: string) {
  const offset = PIECE / 16;
  const len = PIECE / 6;
  c.strokeStyle = color;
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

export function drawBoardLines(c: Ctx, color: string, alpha: number, lineWidth = PIECE / 80) {
  c.save();
  c.strokeStyle = color;
  c.globalAlpha = alpha;
  c.lineWidth = lineWidth;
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
    drawStars(c, POS + PIECE * i, POS + PIECE * 3, style, color);
    drawStars(c, POS + PIECE * i, POS + PIECE * 6, style, color);
  }
  for (let i = 1; i < 9; i += 6) {
    drawStars(c, POS + PIECE * i, POS + PIECE * 2, "lr", color);
    drawStars(c, POS + PIECE * i, POS + PIECE * 7, "lr", color);
  }
  c.restore();
}

export const FACE_FONT =
  '"KaiTi", "STKaiti", "楷体", "Kaiti SC", "SimSun", "宋体", "Microsoft YaHei", serif';

/** 河界文字；riverText 由调用方决定（主棋盘「楚河漢界」、预览「RCHESS」）。 */
function drawRiverText(c: Ctx, text: string, color: string, alpha: number) {
  if (!text) return;
  c.save();
  c.fillStyle = color;
  c.globalAlpha = alpha;
  c.textAlign = "center";
  c.textBaseline = "middle";
  const cy = POS + 4.5 * PIECE;
  if (text.length === 4) {
    const size = PIECE * 0.62;
    c.font = `${size}px ${FACE_FONT}`;
    c.fillText(text[0], POS + PIECE * 2, cy);
    c.fillText(text[1], POS + PIECE * 3, cy);
    c.fillText(text[2], POS + PIECE * 5, cy);
    c.fillText(text[3], POS + PIECE * 6, cy);
  } else {
    // 非四字（拉丁字母，如 RCHESS）：用衬线体逐字加宽字距铺开，横贯河界中间，
    // 避免 6 个字母挤成一团、也不至于用楷体的西文字形显得别扭。
    const size = PIECE * 0.6;
    // actualBoundingBox 是相对 textBaseline 量的，必须先切到 alphabetic 再测量，
    // 否则拿到的是「middle 中线到墨迹上下缘」的距离，反推出的基线会整行偏上。
    c.textBaseline = "alphabetic";
    c.font = `600 ${size}px "Optima", "Palatino Linotype", "Book Antiqua", Georgia, "Times New Roman", serif`;
    const chars = Array.from(text);
    const widths = chars.map((ch) => c.measureText(ch).width);
    const track = size * 0.18;
    const total =
      widths.reduce((sum, w) => sum + w, 0) + track * Math.max(0, chars.length - 1);
    // 按字形墨迹上下缘（而不是 em 框中线）垂直居中：全大写没有下伸部，
    // 直接以 middle 落笔会让字母整体偏上，这里按 ascent/descent 反推基线。
    const metrics = c.measureText(text);
    const ascent = metrics.actualBoundingBoxAscent || size * 0.7;
    const descent = metrics.actualBoundingBoxDescent || 0;
    const baseline = cy + (ascent - descent) / 2;
    let x = W / 2 - total / 2;
    chars.forEach((ch, i) => {
      c.fillText(ch, x + widths[i] / 2, baseline);
      x += widths[i] + track;
    });
  }
  c.restore();
}

/* ---------------- 线路编号 ---------------- */

const CN_DIGITS = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

/**
 * 线路编号：棋盘上下两条边各标一排九条纵线。
 * 编号按各自视角的「从右到左」排，红方用中文数字一~九，黑方用阿拉伯数字 1~9：
 * - 红方在下方时，红的一在最右（x=8），九在最左；
 * - 黑方在下方时，黑的 1 在最右（x=0），9 在最左。
 * 翻转棋盘时上下两排跟着换边，观感与棋子一致（编号文字始终正向）。
 */
function drawFileLabels(c: Ctx, color: string, alpha: number, flipped: boolean) {
  const size = PIECE * 0.36;
  // 编号排在棋盘外圈留白里：上下各一排，居留白带的中间
  const topY = POS * 0.5;
  const bottomY = (H + POS + PIECE * 9) / 2;
  // 红方在下方时红排落脚边，翻转后换到上边
  const redY = flipped ? topY : bottomY;
  const blackY = flipped ? bottomY : topY;
  c.save();
  c.fillStyle = color;
  c.globalAlpha = alpha;
  c.textAlign = "center";
  c.textBaseline = "middle";

  c.font = `${size}px ${FACE_FONT}`;
  for (let col = 0; col < 9; col++) {
    // col 是屏幕列（左→右），x 是棋盘逻辑列
    const x = flipped ? 8 - col : col;
    // 红方 x=8 → 一 … x=0 → 九
    c.fillText(CN_DIGITS[9 - x], POS + PIECE * col, redY);
  }

  // 黑方用阿拉伯数字：和河界字母同一族衬线体，数字比汉字窄，字号略收一点。
  c.font = `600 ${size * 0.92}px "Optima", "Palatino Linotype", "Book Antiqua", Georgia, "Times New Roman", serif`;
  for (let col = 0; col < 9; col++) {
    // 黑方 x=0 → 1 … x=8 → 9
    const x = flipped ? 8 - col : col;
    c.fillText(`${x + 1}`, POS + PIECE * col, blackY);
  }
  c.restore();
}

const luminanceCache = new WeakMap<HTMLImageElement, number>();/** 采样底图平均亮度，决定格线与河界字用深色还是浅色。 */
export function sampleImageLuminance(img: HTMLImageElement): number {
  const cached = luminanceCache.get(img);
  if (cached !== undefined) return cached;
  let value = 0.7;
  try {
    const sample = document.createElement("canvas");
    sample.width = 8;
    sample.height = 8;
    const ctx = sample.getContext("2d");
    if (ctx) {
      ctx.drawImage(img, 0, 0, 8, 8);
      const data = ctx.getImageData(0, 0, 8, 8).data;
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) {
        sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      }
      value = sum / (data.length / 4) / 255;
    }
  } catch {
    // 跨域/解码异常时退回深色方案
  }
  luminanceCache.set(img, value);
  return value;
}

export interface BoardSkinPaint {
  img: HTMLImageElement;
  grid: BoardGrid;
}

export interface PaintBoardOptions {
  themeId: string;
  /** 自定义底图；仅 themeId === "custom" 时生效 */
  customImg?: HTMLImageElement | null;
  /** 棋盘皮肤底图；仅 themeId === "skin" 时生效 */
  skin?: BoardSkinPaint | null;
  /** 河界文字，默认「楚河漢界」，传空串不画（皮肤图的河界字是烘焙在图里的） */
  riverText?: string;
  /** 是否画出上下两侧的线路编号（九条纵线） */
  labels?: boolean;
  /** 棋盘是否翻转：翻转后上下两边的红/黑编号跟着换边 */
  flipped?: boolean;
}

/** 皮肤图边缘色：图片比画布小的时候用它补齐余量，避免出现半透明描边。 */
const edgeColorCache = new WeakMap<HTMLImageElement, string>();

function skinEdgeColor(img: HTMLImageElement): string {
  const cached = edgeColorCache.get(img);
  if (cached) return cached;
  let color = "rgba(0,0,0,0)";
  try {
    const sample = document.createElement("canvas");
    sample.width = 24;
    sample.height = 24;
    const ctx = sample.getContext("2d");
    if (ctx) {
      ctx.drawImage(img, 0, 0, 24, 24);
      const data = ctx.getImageData(0, 0, 24, 24).data;
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let y = 0; y < 24; y++) {
        for (let x = 0; x < 24; x++) {
          if (x !== 1 && x !== 22 && y !== 1 && y !== 22) continue;
          const i = (y * 24 + x) * 4;
          if (data[i + 3] < 200) continue;
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          n++;
        }
      }
      if (n) color = `rgb(${Math.round(r / n)}, ${Math.round(g / n)}, ${Math.round(b / n)})`;
    }
  } catch {
    // 解码异常时退回透明（相当于不做补边）
  }
  edgeColorCache.set(img, color);
  return color;
}

/**
 * 贴棋盘皮肤图：这张图自带格线与河界字，只按清单里的网格坐标
 * 把图缩放到「一格 = 72px」的坐标系上，不额外画线。
 * 图片尺寸通常和画布不一致（小一点就是留边、大一点就自然裁掉），
 * 留边处用图片边缘色补齐，视觉上像画框继续延伸出去。
 */
function paintSkinBoard(c: Ctx, skin: BoardSkinPaint) {
  const { img, grid } = skin;
  const sx = PIECE / grid.cellX;
  const sy = PIECE / grid.cellY;
  const dw = img.naturalWidth * sx;
  const dh = img.naturalHeight * sy;
  const dx = POS - grid.x * sx;
  const dy = POS - grid.y * sy;

  const ring = skinEdgeColor(img);
  if (ring !== "rgba(0,0,0,0)" && (dx > 0 || dy > 0 || dx + dw < W || dy + dh < H)) {
    c.fillStyle = ring;
    if (dy > 0) c.fillRect(0, 0, W, dy);
    if (dy + dh < H) c.fillRect(0, dy + dh, W, H - (dy + dh));
    const top = Math.max(0, dy);
    const bottom = Math.min(H, dy + dh);
    const h = Math.max(0, bottom - top);
    if (dx > 0 && h > 0) c.fillRect(0, top, dx, h);
    if (dx + dw < W && h > 0) c.fillRect(dx + dw, top, W - (dx + dw), h);
  }

  c.save();
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = "high";
  c.drawImage(img, dx, dy, dw, dh);
  c.restore();
}

/**
 * 河界字（「楚河漢界」/「RCHESS」）实际使用的颜色。
 * 评估条的中线要用它——换棋盘主题、皮肤或自定义底图都会跟着变，
 * 所以这里必须和 paintBoard 走同一套判定，不能写死某个色值。
 */
export function riverTone(opts: PaintBoardOptions): string {
  if (opts.themeId === "skin" && opts.skin && opts.skin.img.naturalWidth > 0) {
    return sampleImageLuminance(opts.skin.img) < 0.5 ? CUSTOM_DARK.river : CUSTOM_LIGHT.river;
  }
  if (opts.themeId === "custom" && opts.customImg && opts.customImg.naturalWidth > 0) {
    return sampleImageLuminance(opts.customImg) < 0.5 ? CUSTOM_DARK.river : CUSTOM_LIGHT.river;
  }
  const palette = boardThemeById(opts.themeId) ?? boardThemeById(DEFAULT_BOARD_THEME_ID)!;
  return palette.river;
}

/**
 * 一次性画好整张棋盘（底纹 + 格线 + 河界字）。
 * 产物可缓存成离屏 canvas，动画帧只贴图。
 */
export function paintBoard(c: Ctx, opts: PaintBoardOptions) {
  // 素材还在加载：这一帧先不画棋盘，避免闪一下别的主题。
  if (opts.themeId === "loading") return;
  if (opts.themeId === "skin" && opts.skin && opts.skin.img.naturalWidth > 0) {
    paintSkinBoard(c, opts.skin);
    // 皮肤图里没有编号：按底图明暗选一套墨色补上去，和其它主题观感一致。
    if (opts.labels) {
      const ink = sampleImageLuminance(opts.skin.img) < 0.5 ? CUSTOM_DARK : CUSTOM_LIGHT;
      drawFileLabels(c, ink.river, 0.62, !!opts.flipped);
    }
    return;
  }

  const palette =
    opts.themeId === "custom" && opts.customImg && opts.customImg.naturalWidth > 0
      ? null
      : boardThemeById(opts.themeId) ?? boardThemeById(DEFAULT_BOARD_THEME_ID)!;

  let colors: Pick<BoardTheme, "line" | "river" | "lineAlpha">;

  if (palette) {
    palette.paint(c);
    colors = palette;
  } else {
    const img = opts.customImg!;
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    const scale = Math.max(W / iw, H / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    c.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
    colors = sampleImageLuminance(img) < 0.5 ? CUSTOM_DARK : CUSTOM_LIGHT;
  }

  drawBoardLines(c, colors.line, colors.lineAlpha);
  drawRiverText(c, opts.riverText === undefined ? "楚河漢界" : opts.riverText, colors.river, 0.92);
  // 线路编号最后画，压在格线与河界字之上，且只在主棋盘开启（预览条带不画）。
  if (opts.labels) drawFileLabels(c, colors.river, 0.66, !!opts.flipped);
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

/** 把自定义棋盘图片（本地路径 / data URL / asset URL）解成可绘制的 Image。 */
async function resolveCustomBoardImage(src: string): Promise<HTMLImageElement | null> {
  let url = src;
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

/** 一套棋盘的完整绘制素材：程序化主题 / 自定义底图 / 皮肤图三选一。 */
export interface BoardVisual {
  themeId: string;
  customImg: HTMLImageElement | null;
  skin: BoardSkinPaint | null;
}

/** 按存储值准备棋盘素材（皮肤图要等解码，皮肤缺图时自动退回程序化主题）。 */
export async function loadBoardVisual(stored: string | undefined | null): Promise<BoardVisual> {
  const style = boardStyleOf(stored);

  if (style.skinId) {
    const def: BoardSkin | undefined = boardSkinById(style.skinId);
    if (def) {
      const img = await loadBoardSkinImage(def);
      if (img) return { themeId: "skin", customImg: null, skin: { img, grid: def.grid } };
    }
    return { themeId: defaultBoardThemeId(), customImg: null, skin: null };
  }

  if (style.customSrc) {
    return { themeId: "custom", customImg: await resolveCustomBoardImage(style.customSrc), skin: null };
  }

  return { themeId: style.themeId, customImg: null, skin: null };
}
