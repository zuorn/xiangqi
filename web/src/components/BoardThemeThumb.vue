<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { BOARD, paintBoard } from "../services/boardTheme";

/**
 * 棋盘主题缩略图：按主题在整盘坐标系里画一遍，再等比缩放到小画布。
 * 与主棋盘共用 paintBoard，所以缩略图和实际换上的棋盘一定一致。
 */
const props = defineProps<{ themeId: string }>();

const canvas = ref<HTMLCanvasElement | null>(null);
let ro: ResizeObserver | null = null;

function draw() {
  const el = canvas.value;
  if (!el) return;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const w = el.clientWidth || 96;
  const h = el.clientHeight || 106;
  if (!w || !h) return;
  el.width = Math.round(w * dpr);
  el.height = Math.round(h * dpr);
  const c = el.getContext("2d");
  if (!c) return;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  const scale = Math.min(w / BOARD.W, h / BOARD.H);
  c.save();
  c.translate((w - BOARD.W * scale) / 2, (h - BOARD.H * scale) / 2);
  c.scale(scale, scale);
  // 缩略图只展示底纹与格线，河界字在 1/8 尺寸下看不清，省掉更干净。
  paintBoard(c, { themeId: props.themeId, riverText: "" });
  c.restore();
}

onMounted(() => {
  draw();
  if (canvas.value) {
    ro = new ResizeObserver(draw);
    ro.observe(canvas.value);
  }
});

onBeforeUnmount(() => {
  ro?.disconnect();
  ro = null;
});

watch(() => props.themeId, draw);
</script>

<template>
  <canvas ref="canvas" class="board-theme-thumb" />
</template>

<style scoped>
.board-theme-thumb {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 6px;
}
</style>
