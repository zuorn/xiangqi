<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useEditStore } from "../stores/edit";
import { useSettingsStore } from "../stores/settings";
import {
  consumeDragClick,
  dragState,
  pressPiece
} from "../services/editDrag";
import {
  drawPieceDisc,
  loadPieceVisual,
  pieceSpriteKey,
  type PieceVisual
} from "../services/pieceTheme";

/** 与棋盘一致的繁体字形 */
const WORDS: Record<string, string> = {
  r: "車", n: "馬", b: "象", a: "士", k: "將", c: "炮", p: "卒",
  R: "車", N: "馬", B: "相", A: "仕", K: "帥", C: "炮", P: "兵"
};

const edit = useEditStore();
const prefs = useSettingsStore();

const trayEl = ref<HTMLElement | null>(null);

const redSlots = computed(() => edit.redSlots);
const blackSlots = computed(() => edit.blackSlots);

/** 某类棋子的固定枚数已经摆满：置灰、不能再点选 */
function isDim(ch: string): boolean {
  return edit.exhausted(ch);
}

function slotTitle(ch: string): string {
  return isDim(ch) ? `${WORDS[ch]}已摆满` : `摆放${WORDS[ch]}（剩 ${edit.remainOf(ch)} 枚）`;
}

/** 按下托盘里的棋子：移动超过阈值就变成拖拽，直接拖到棋盘上 */
function onSlotDown(ch: string, ev: PointerEvent) {
  if (ev.button !== 0 || isDim(ch)) return;
  pressPiece(ch, "tray", null, ev);
}

/** 点一下（没拖动）仍然是把这颗子拿到手里，之后点棋盘再放 */
function pick(ch: string) {
  // 刚刚是一次拖拽的收尾，这次 click 不算数
  if (consumeDragClick()) return;
  edit.selectBrush(ch);
}

/** 正在被拖出棋子盒的那一格：抬起、淡出，表示子已经离开盒子 */
function isLifting(ch: string): boolean {
  return dragState.active && dragState.origin === "tray" && dragState.ch === ch;
}

/* ---------------- 用与棋盘同一套棋子材质把棋子画成小画布 ---------------- */

const canvases = new Map<string, HTMLCanvasElement>();
let visual: PieceVisual | null = null;
let ro: ResizeObserver | null = null;

function setCanvas(ch: string, el: HTMLCanvasElement | null) {
  if (el) canvases.set(ch, el);
  else canvases.delete(ch);
}

/** 一枚棋子：按当前槽位尺寸（= 棋盘一格）画，圆面直径与盘上棋子一致 */
function paintOne(ch: string) {
  const el = canvases.get(ch);
  if (!el || !visual) return;
  const css = el.clientWidth || el.parentElement?.clientWidth || 0;
  if (!css) return;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const px = Math.round(css * dpr);
  if (el.width !== px || el.height !== px) {
    el.width = px;
    el.height = px;
  }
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
    x: css / 2,
    y: css / 2,
    size: css
  });
}

function paintAll() {
  for (const ch of canvases.keys()) paintOne(ch);
}

async function reload() {
  visual = await loadPieceVisual(prefs.skin.piece);
  paintAll();
}

onMounted(() => {
  void reload();
  // 槽位尺寸由棋盘写出的 --piece-cell 决定，窗口一变尺寸就重画
  if (trayEl.value) {
    ro = new ResizeObserver(() => paintAll());
    ro.observe(trayEl.value);
  }
});

onBeforeUnmount(() => {
  ro?.disconnect();
  ro = null;
});

// 主题里换了棋子材质：跟着换
watch(() => prefs.skin.piece, () => void reload());
</script>

<template>
  <!-- 棋子盒放在棋盘下方：红一行、黑一行，先手选择在右侧。
       盒子底色沿用棋盘主题色（--board-bg），棋子用棋盘同一套材质，
       尺寸是一格大小，圆面直径因此与盘上棋子完全一致。 -->
  <div ref="trayEl" class="edit-tray-block">
    <div class="edit-tray">
      <div class="tray-row">
        <button
          v-for="ch in redSlots"
          :key="ch"
          type="button"
          class="tray-slot"
          :class="{ dim: isDim(ch), picked: edit.brush === ch, lifting: isLifting(ch) }"
          :title="slotTitle(ch)"
          :disabled="isDim(ch)"
          @pointerdown="onSlotDown(ch, $event)"
          @click="pick(ch)"
        >
          <canvas
            :ref="(el) => setCanvas(ch, el as HTMLCanvasElement | null)"
            class="tray-face"
          ></canvas>
        </button>
      </div>
      <div class="tray-row">
        <button
          v-for="ch in blackSlots"
          :key="ch"
          type="button"
          class="tray-slot"
          :class="{ dim: isDim(ch), picked: edit.brush === ch, lifting: isLifting(ch) }"
          :title="slotTitle(ch)"
          :disabled="isDim(ch)"
          @pointerdown="onSlotDown(ch, $event)"
          @click="pick(ch)"
        >
          <canvas
            :ref="(el) => setCanvas(ch, el as HTMLCanvasElement | null)"
            class="tray-face"
          ></canvas>
        </button>
      </div>
    </div>

    <div class="edit-turn">
      <span class="edit-turn-title">先手</span>
      <div class="turn-options">
        <button
          type="button"
          class="turn-btn"
          :class="{ active: edit.turn === 'red' }"
          @click="edit.setTurn('red')"
        >
          <span class="turn-dot red" aria-hidden="true"></span>
          <span>红先</span>
        </button>
        <button
          type="button"
          class="turn-btn"
          :class="{ active: edit.turn === 'black' }"
          @click="edit.setTurn('black')"
        >
          <span class="turn-dot black" aria-hidden="true"></span>
          <span>黑先</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 盒子与先手卡都取棋盘底色：同一块木纹上的家具，不再像右栏那种灰色面板 */
.edit-tray-block {
  /* 与棋盘同宽同左缘：宽度取棋盘量出来的 --board-w，左缘自然对齐 */
  width: var(--board-w, 100%);
  display: flex;
  align-items: stretch;
  gap: 8px;
  min-width: 0;
}

.edit-tray {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px 6px;
  border-radius: 10px;
  border: 1px solid rgba(62, 38, 14, 0.32);
  background-color: var(--board-bg, #c8a06a);
  background-image: linear-gradient(180deg, rgba(255, 250, 235, 0.16), rgba(60, 32, 6, 0.14));
  box-shadow: inset 0 1px 0 rgba(255, 248, 230, 0.4), 0 1px 2px rgba(40, 22, 4, 0.18);
  min-width: 0;
}

.tray-row {
  flex: 1 1 auto;
  display: flex;
  /* 一行 7 颗在盒子整宽内均匀分布，和参考站一样铺满；极窄时裁掉溢出而不是撑破圆角 */
  justify-content: space-between;
  gap: 0;
  min-width: 0;
  overflow: hidden;
}

.tray-slot {
  flex: none;
  /* 与棋盘一格同宽，棋子画满这一格，圆面直径就等于盘上棋子 */
  width: var(--piece-cell, 38px);
  height: var(--piece-cell, 38px);
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  /* 拖拽手势不要被当成滚动 */
  touch-action: none;
  /* 盒子里的棋子默认是亮的；只有这一类摆满固定枚数后才置灰 */
  opacity: 1;
  transition: transform 0.14s ease, opacity 0.14s ease, filter 0.14s ease, box-shadow 0.14s ease;
}

.tray-face {
  width: 100%;
  height: 100%;
  display: block;
  pointer-events: none;
}

.tray-slot:not(:disabled):hover {
  transform: translateY(-1px);
}

.tray-slot:not(:disabled):hover .tray-face {
  filter: drop-shadow(0 2px 3px rgba(40, 22, 4, 0.28));
}

.tray-slot.picked {
  transform: translateY(-1px);
  box-shadow: 0 0 0 2px rgba(var(--state-blue-rgb), 0.55), 0 3px 8px rgba(40, 22, 4, 0.24);
}

/* 正在拖出盒子的那一格：让位给跟着光标的幽灵棋子 */
.tray-slot.lifting {
  opacity: 0.35;
  transform: scale(0.94);
}

/* 摆满：整颗褪成灰色，且不可再点选 */
.tray-slot.dim,
.tray-slot.dim:disabled {
  opacity: 0.42;
  filter: grayscale(1) brightness(0.85);
  cursor: default;
}

.edit-turn {
  /* 占盒子宽度的两成多，跟棋盘一起缩放；宽度不够时先让它收窄，保住棋子盒 */
  flex: 0 1 22%;
  min-width: 104px;
  max-width: 210px;
  position: relative;
  display: flex;
  flex-direction: column;
  /* 不留内边距：上下两半正好各占卡片高度的一半 */
  padding: 0;
  gap: 0;
  overflow: hidden;
  border-radius: 10px;
  border: 1px solid rgba(62, 38, 14, 0.32);
  background-color: var(--board-bg, #c8a06a);
  background-image: linear-gradient(180deg, rgba(255, 250, 235, 0.16), rgba(60, 32, 6, 0.14));
  box-shadow: inset 0 1px 0 rgba(255, 248, 230, 0.4), 0 1px 2px rgba(40, 22, 4, 0.18);
}

/* 「先手」是小题注，浮在右上角，不参与高度分配 */
.edit-turn-title {
  position: absolute;
  top: 6px;
  right: 10px;
  z-index: 1;
  font-size: 11px;
  letter-spacing: 0.5px;
  color: rgba(52, 30, 8, 0.62);
  pointer-events: none;
}

.turn-options {
  display: flex;
  flex-direction: column;
  gap: 0;
  flex: 1;
  min-height: 0;
}

.turn-btn {
  flex: 1 1 50%;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 0 12px;
  border: 0;
  border-radius: 0;
  background: none;
  color: rgba(52, 30, 8, 0.78);
  font: inherit;
  /* 字号跟着棋盘格子一起放大，窄窗口也不会挤在一起 */
  font-size: clamp(17px, calc(var(--piece-cell, 46px) * 0.29), 21px);
  line-height: 1.1;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  min-width: 0;
  transition: background 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
}

/* 两半之间一道极细的分割线 */
.turn-btn + .turn-btn {
  box-shadow: inset 0 1px 0 rgba(62, 38, 14, 0.16);
}

.turn-btn:not(.active):hover {
  background: rgba(255, 250, 235, 0.3);
  color: rgba(42, 22, 4, 0.92);
}

/* 选中的那一半整块铺白，正好是卡片高度的一半 */
.turn-btn.active {
  color: #2a1a08;
  background: #ffffff;
  box-shadow: inset 0 0 0 0.5px rgba(48, 26, 6, 0.18), 0 1px 4px rgba(48, 26, 6, 0.18);
  font-weight: 700;
}

.turn-dot {
  width: clamp(12px, calc(var(--piece-cell, 46px) * 0.22), 16px);
  height: clamp(12px, calc(var(--piece-cell, 46px) * 0.22), 16px);
  border-radius: 50%;
  flex: none;
}

.turn-dot.red {
  background: #d0392e;
}

.turn-dot.black {
  background: transparent;
  border: 1.5px solid rgba(40, 22, 6, 0.72);
}

.turn-btn.active .turn-dot.black {
  background: #1a1c20;
  border-color: #1a1c20;
}
</style>
