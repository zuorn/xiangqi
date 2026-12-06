/**
 * 摆棋页的拖拽：托盘里的子直接拖到棋盘上，棋盘上的子也能拖着换位置。
 *
 * 统一的指针状态机：
 * - pointerdown 记下候选（棋子、来源、起始格）；
 * - 指针移动超过阈值才真正进入拖拽：从棋盘上拿起的子会先把原位清空，
 *   棋子跟着光标走（一个 fixed 的幽灵画布）；
 * - 松手时按棋盘登记的“屏幕坐标 → 格子”换算落子：落在棋盘上就放下去，
 *   落在棋盘外就把拿起的子放回原位；
 * - 拖拽之后紧跟的那次 click 要吞掉，否则会被当成“点了一下”（选起 / 拿起）。
 */
import { reactive } from "vue";
import { drawPieceDisc, loadPieceVisual, pieceSpriteKey, type PieceVisual } from "./pieceTheme";
import { useEditStore } from "../stores/edit";
import { useSettingsStore } from "../stores/settings";
import type { CellPoint } from "../stores/game";

export type DragOrigin = "tray" | "board";

interface DragState {
  /** 是否真的在拖（越过阈值） */
  active: boolean;
  /** 被拖的棋子字符 */
  ch: string;
  /** 来自棋子盒还是棋盘 */
  origin: DragOrigin;
  /** 从棋盘上拿起时的原始格子 */
  from: CellPoint | null;
  /** 光标当前命中的棋盘格子（在棋盘外为 null） */
  cell: CellPoint | null;
}

export const dragState = reactive<DragState>({
  active: false,
  ch: "",
  origin: "tray",
  from: null,
  cell: null
});

/** 与棋盘一致的字形 */
const WORDS: Record<string, string> = {
  r: "車", n: "馬", b: "象", a: "士", k: "將", c: "炮", p: "卒",
  R: "車", N: "馬", B: "相", A: "仕", K: "帥", C: "炮", P: "兵"
};

/** 越过这个距离才算拖，否则仍然按一次点击处理 */
const DRAG_THRESHOLD = 5;

interface Press {
  ch: string;
  origin: DragOrigin;
  from: CellPoint | null;
  x: number;
  y: number;
}

let press: Press | null = null;
let hitTest: ((clientX: number, clientY: number) => CellPoint | null) | null = null;
let suppressClick = false;

let ghost: HTMLCanvasElement | null = null;
let visual: PieceVisual | null = null;
let visualKey = "";
let savedCursor = "";

/** 棋盘把「屏幕坐标 → 棋盘格子」的换算登记进来 */
export function registerBoardHitTest(fn: (clientX: number, clientY: number) => CellPoint | null) {
  hitTest = fn;
}

export function unregisterBoardHitTest(fn: (clientX: number, clientY: number) => CellPoint | null) {
  if (hitTest === fn) hitTest = null;
}

/** 拖拽结束后紧接着的那次 click：true 表示这次点击应当被忽略 */
export function consumeDragClick(): boolean {
  const was = suppressClick;
  suppressClick = false;
  return was;
}

/** 指针按下：先只记候选，移动超过阈值才升级成拖拽 */
export function pressPiece(
  ch: string,
  origin: DragOrigin,
  from: CellPoint | null,
  ev: PointerEvent
) {
  if (press || dragState.active) return;
  if (!WORDS[ch]) return;
  press = { ch, origin, from: from ? { ...from } : null, x: ev.clientX, y: ev.clientY };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp, true);
  window.addEventListener("pointercancel", onCancel, true);
  window.addEventListener("keydown", onKey, true);
}

function detach() {
  window.removeEventListener("pointermove", onMove);
  window.removeEventListener("pointerup", onUp, true);
  window.removeEventListener("pointercancel", onCancel, true);
  window.removeEventListener("keydown", onKey, true);
}

function onMove(ev: PointerEvent) {
  if (!press) return;
  if (!dragState.active) {
    if (Math.hypot(ev.clientX - press.x, ev.clientY - press.y) < DRAG_THRESHOLD) return;
    if (!beginDrag()) return;
  }
  dragState.cell = hitTest ? hitTest(ev.clientX, ev.clientY) : null;
  moveGhost(ev.clientX, ev.clientY);
}

function beginDrag(): boolean {
  if (!press) return false;
  const edit = useEditStore();
  // 摆满的那一类不再能摆，保险起见再拦一道
  if (press.origin === "tray" && edit.exhausted(press.ch)) return false;

  dragState.active = true;
  dragState.ch = press.ch;
  dragState.origin = press.origin;
  dragState.from = press.from ? { ...press.from } : null;
  dragState.cell = null;

  // 从棋盘上拿起：原位先清空，棋子跟着光标走；没落成就放回去
  if (press.from) edit.setCell(press.from.x, press.from.y, " ");

  savedCursor = document.body.style.cursor;
  document.body.style.cursor = "grabbing";
  void showGhost(press.ch, press.x, press.y);
  return true;
}

function onUp(ev: PointerEvent) {
  if (!press) return;
  const wasDragging = dragState.active;
  const ch = dragState.ch;
  const from = dragState.from;
  const target = wasDragging && hitTest ? hitTest(ev.clientX, ev.clientY) : null;
  detach();
  press = null;

  if (wasDragging) {
    const edit = useEditStore();
    if (target) {
      edit.dropPiece(target.x, target.y, ch);
    } else if (from) {
      // 落在棋盘外：拿起的子回到原位
      edit.setCell(from.x, from.y, ch);
    }
    // 吞掉这次拖拽后紧跟的 click
    suppressClick = true;
  }
  resetDrag();
}

function onCancel() {
  if (!press) return;
  const wasDragging = dragState.active;
  const ch = dragState.ch;
  const from = dragState.from;
  detach();
  press = null;
  if (wasDragging) {
    if (from) useEditStore().setCell(from.x, from.y, ch);
    suppressClick = true;
  }
  resetDrag();
}

function onKey(ev: KeyboardEvent) {
  if (ev.key === "Escape") onCancel();
}

function resetDrag() {
  dragState.active = false;
  dragState.ch = "";
  dragState.origin = "tray";
  dragState.from = null;
  dragState.cell = null;
  document.body.style.cursor = savedCursor;
  savedCursor = "";
  hideGhost();
}

/* ---------------- 跟着光标的幽灵棋子 ---------------- */

/** 与棋盘上同尺寸：棋盘把 --piece-d（一局棋子的实际直径）写在 .board-col 上 */
function pieceDiameter(): number {
  const host = document.querySelector<HTMLElement>(".board-col");
  if (host) {
    const d = parseFloat(getComputedStyle(host).getPropertyValue("--piece-d"));
    if (d > 0) return d;
    const cell = parseFloat(getComputedStyle(host).getPropertyValue("--piece-cell"));
    if (cell > 0) return cell * 0.89;
  }
  return 40;
}

function ensureGhost(): HTMLCanvasElement {
  if (!ghost) {
    ghost = document.createElement("canvas");
    ghost.className = "edit-drag-ghost";
    Object.assign(ghost.style, {
      position: "fixed",
      left: "0px",
      top: "0px",
      pointerEvents: "none",
      zIndex: "9999",
      transform: "translate(-50%, -50%)",
      filter: "drop-shadow(0 6px 10px rgba(30, 16, 2, 0.35))",
      willChange: "left, top"
    } satisfies Partial<CSSStyleDeclaration>);
    document.body.appendChild(ghost);
  }
  return ghost;
}

function moveGhost(x: number, y: number) {
  const el = ensureGhost();
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
}

async function showGhost(ch: string, x: number, y: number) {
  const el = ensureGhost();
  moveGhost(x, y);
  const prefs = useSettingsStore();
  const key = prefs.skin.piece ?? "";
  if (!visual || visualKey !== key) {
    visual = await loadPieceVisual(key);
    visualKey = key;
    // 加载期间拖拽可能已经结束，别再往画布上画
    if (!dragState.active) return;
  }
  paintGhost(el, ch);
}

function paintGhost(el: HTMLCanvasElement, ch: string) {
  if (!visual) return;
  const size = pieceDiameter();
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const px = Math.max(1, Math.round(size * dpr));
  if (el.width !== px || el.height !== px) {
    el.width = px;
    el.height = px;
  }
  el.style.width = `${size}px`;
  el.style.height = `${size}px`;
  const c = el.getContext("2d");
  if (!c) return;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, px, px);
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawPieceDisc(c, {
    themeId: visual.themeId,
    customImg: visual.customImg,
    bitmapImg: visual.sprites?.get(pieceSpriteKey(ch)) ?? null,
    bitmapBox: visual.box,
    isRed: ch >= "A" && ch <= "Z",
    word: WORDS[ch] ?? "",
    x: size / 2,
    y: size / 2,
    size
  });
}

function hideGhost() {
  ghost?.remove();
  ghost = null;
}
