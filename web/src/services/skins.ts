/**
 * 皮肤资源（resources/skins）：
 * - 目录结构：resources/skins/board/<hash>/board.webp、resources/skins/piece/<hash>/*.webp，
 *   每个文件夹自带 skin.json（名称取 meta.title / meta.text，作者 meta.author）；
 * - 前端不直接读 skin.json，而是读构建期生成好的一份清单
 *   resources/skins/manifest.json（scripts/gen-skins.mjs 生成），
 *   清单里已经换算好棋盘网格在图片像素坐标下的原点与格距，运行时无需测量；
 * - 图片地址：Tauri 下走 resource 目录（asset 协议），浏览器调试走 vite 的 publicDir
 *   （vite root=web，publicDir=../resources，所以 /skins/... 可直接访问）。
 */

import { convertFileSrc } from "@tauri-apps/api/core";
import { resolveResource } from "@tauri-apps/api/path";
import manifest from "../../../resources/skins/manifest.json";

/** 棋盘图内网格：原点（最左上角的交点）与格距，单位是图片像素。 */
export interface BoardGrid {
  x: number;
  y: number;
  cellX: number;
  cellY: number;
  /** 是否由脚本实测得到（否则是按 skin.json 的 params 推算的） */
  measured?: boolean;
}

export interface BoardSkin {
  id: string;
  title: string;
  author: string;
  like: number;
  /** 相对 resources 目录的图片路径，如 skins/board/<id>/board.webp */
  path: string;
  width: number;
  height: number;
  grid: BoardGrid;
}

export interface PieceSkin {
  id: string;
  title: string;
  author: string;
  like: number;
  /** 相对 resources 目录的目录，如 skins/piece/<id> */
  dir: string;
  ext: string;
  /** 贴图盒相对一格的倍数（按 alpha 包围盒归一化过，各套圆盘大小一致） */
  box: number;
}

export const BOARD_SKINS: BoardSkin[] = manifest.boards as BoardSkin[];
export const PIECE_SKINS: PieceSkin[] = manifest.pieces as PieceSkin[];

/** 默认棋子皮肤（棋盘默认用内置胡桃木，这里只剩棋子的默认皮肤 id）。 */
export const DEFAULT_BOARD_SKIN_ID = "c0f7cba35e9145fbbbce626654a54d95"; // 桦木棋盘（备用）
export const DEFAULT_PIECE_SKIN_ID = "cc1ff88cc779416c81987e46ffe61470"; // 八卦棋子

export function boardSkinById(id: string | undefined | null): BoardSkin | undefined {
  if (!id) return undefined;
  return BOARD_SKINS.find((s) => s.id === id);
}

export function pieceSkinById(id: string | undefined | null): PieceSkin | undefined {
  if (!id) return undefined;
  return PIECE_SKINS.find((s) => s.id === id);
}

/** 皮肤目录里的相对路径 → 候选 URL 列表（Tauri 资源目录优先，浏览器走 publicDir）。 */
async function candidateUrls(relative: string): Promise<string[]> {
  const urls: string[] = [];
  try {
    const path = await resolveResource(relative);
    urls.push(convertFileSrc(path));
  } catch {
    /* 纯浏览器调试环境没有 Tauri 资源目录 */
  }
  urls.push(`/${relative}`);
  return urls;
}

function decode(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

const imageCache = new Map<string, Promise<HTMLImageElement | null>>();

/** 加载一张皮肤图片（带缓存）。两个候选地址都失败时返回 null。 */
export function loadSkinImage(relative: string): Promise<HTMLImageElement | null> {
  const cached = imageCache.get(relative);
  if (cached) return cached;
  const task = (async () => {
    for (const url of await candidateUrls(relative)) {
      const img = await decode(url);
      if (img) return img;
    }
    return null;
  })();
  imageCache.set(relative, task);
  return task;
}

/** 加载一套棋盘的底图。 */
export function loadBoardSkinImage(skin: BoardSkin): Promise<HTMLImageElement | null> {
  return loadSkinImage(skin.path);
}

/** 棋子兵种字母：与图片文件名里的 w/b + 兵种一一对应。 */
const PIECE_LETTERS = ["r", "n", "b", "a", "k", "c", "p"] as const;

/** 棋子字符（"K"/"p"…）→ 皮肤图片键（"wr"/"bk"…）。 */
export function pieceSkinFileKey(ch: string): string {
  const letter = ch.toLowerCase();
  if (!PIECE_LETTERS.includes(letter as (typeof PIECE_LETTERS)[number])) return "";
  const side = ch >= "A" && ch <= "Z" ? "w" : "b";
  return `${side}${letter}`;
}

const setCache = new Map<string, Promise<Map<string, HTMLImageElement>>>();
const setPending: string[] = [];

/**
 * 加载一套棋子的 14 枚贴图（红 w / 黑 b × 車馬象士將炮兵）。
 * 同一套并发调用共享同一次加载；单枚失败不影响其余棋子。
 */
export function loadPieceSkinImages(skin: PieceSkin): Promise<Map<string, HTMLImageElement>> {
  const cached = setCache.get(skin.id);
  if (cached) return cached;
  const task = (async () => {
    const jobs: Array<Promise<void>> = [];
    const map = new Map<string, HTMLImageElement>();
    for (const side of ["w", "b"] as const) {
      for (const letter of PIECE_LETTERS) {
        const key = `${side}${letter}`;
        jobs.push(
          loadSkinImage(`${skin.dir}/${key}.${skin.ext}`).then((img) => {
            if (img) map.set(key, img);
          })
        );
      }
    }
    await Promise.all(jobs);
    return map;
  })();
  setPending.push(skin.id);
  setCache.set(skin.id, task);
  return task;
}
