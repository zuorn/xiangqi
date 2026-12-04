<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { drawPieceDisc, loadPieceAsset, pieceStyleOf, resolvePieceImage } from "../services/pieceTheme";

/**
 * 棋子缩略图：红帥 + 黑將 两枚并排。
 * - 默认木质：用 resources/images 的贴图，所见即主棋盘效果；
 * - 内置材质：程序化绘制；
 * - 自定义材质图：按实际材质与自动墨色绘制。
 */
const props = defineProps<{ value: string }>();

const canvas = ref<HTMLCanvasElement | null>(null);
let ro: ResizeObserver | null = null;

let style = pieceStyleOf("");
let customImg: HTMLImageElement | null = null;
let assets: { red: HTMLImageElement | null; black: HTMLImageElement | null } = {
  red: null,
  black: null
};
let token = 0;

async function apply(stored: string) {
  const current = ++token;
  style = pieceStyleOf(stored);
  customImg = null;
  assets = { red: null, black: null };
  draw();

  if (style.customSrc) {
    const img = await resolvePieceImage(stored);
    if (current !== token) return;
    customImg = img;
    draw();
    return;
  }
  if (style.themeId === "assets") {
    const [red, black] = await Promise.all([loadPieceAsset("red_king"), loadPieceAsset("black_king")]);
    if (current !== token) return;
    assets = { red, black };
    draw();
  }
}

function draw() {
  const el = canvas.value;
  if (!el) return;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const w = el.clientWidth || 90;
  const h = el.clientHeight || 40;
  if (!w || !h) return;
  el.width = Math.round(w * dpr);
  el.height = Math.round(h * dpr);
  const c = el.getContext("2d");
  if (!c) return;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);

  // 圆面直径取高度 86% 与宽度 40% 的较小值；size 是一格尺寸（圆面 = 0.89×size）。
  const diameter = Math.min(h * 0.86, w * 0.4);
  const size = diameter / 0.89;
  const gap = size * 0.48;
  const cy = h * 0.5;

  drawPieceDisc(c, {
    themeId: style.themeId,
    customImg,
    assetImg: assets.red,
    isRed: true,
    word: "帥",
    x: w * 0.5 - gap,
    y: cy,
    size
  });
  drawPieceDisc(c, {
    themeId: style.themeId,
    customImg,
    assetImg: assets.black,
    isRed: false,
    word: "將",
    x: w * 0.5 + gap,
    y: cy,
    size
  });
}

onMounted(() => {
  draw();
  void apply(props.value);
  if (canvas.value) {
    ro = new ResizeObserver(draw);
    ro.observe(canvas.value);
  }
});

onBeforeUnmount(() => {
  ro?.disconnect();
  ro = null;
});

watch(
  () => props.value,
  (cur) => void apply(cur ?? "")
);
</script>

<template>
  <canvas ref="canvas" class="piece-theme-thumb" />
</template>

<style scoped>
.piece-theme-thumb {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
