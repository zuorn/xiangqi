<script setup lang="ts">
import { computed } from "vue";
import { useEngineStore } from "../stores/engine";
import { useGameStore } from "../stores/game";
import { useNavStore } from "../stores/nav";
import { isMateScore } from "../utils/score";

const game = useGameStore();
const nav = useNavStore();
const engine = useEngineStore();

// 与局势图、棋谱共用当前步：scores 下标 0 为初始局面，第 k 步对应下标 k。
// 停止引擎后用最后一次评分兜底，避免评估条瞬间回到初始 50/50。
const score = computed(() => {
  const index = Math.max(0, Math.min(game.scores.length - 1, nav.cursor + 1));
  const current = game.scores[index] ?? null;
  if (current != null) return current;
  if (!engine.analyzing && nav.atEnd) return engine.lastScore;
  return null;
});

// xiangqiai.com eval-vbar 逻辑：chess.com 风格压缩映射
// red% = 100 / (1 + exp(-score / 400))，+50 分约 53.15%
// 绝杀必须画满：绝杀分是大整数哨兵，若继续走压缩映射会被夹到 ±1000 只能到 92.4%。
const redPercent = computed(() => {
  const s = score.value;
  if (s == null) return 50;
  if (isMateScore(s)) return s > 0 ? 100 : 0;
  const cp = Math.max(-1000, Math.min(1000, s));
  return 100 / (1 + Math.exp(-cp / 400));
});

const title = computed(() => {
  const s = score.value;
  if (s == null) return "局势均势";
  if (isMateScore(s)) return s > 0 ? "红方绝杀" : "黑方绝杀";
  return s >= 0 ? `红方优势 +${s}` : `黑方优势 +${Math.abs(s)}`;
});
</script>

<template>
  <div
    class="eval-bar"
    :class="{ flipped: game.flipped }"
    :title="title"
    aria-hidden="true"
  >
    <div class="eval-vbar__red" :style="{ height: `${redPercent}%` }"></div>
    <div class="eval-vbar__black"></div>
  </div>
</template>

<style scoped>
.eval-bar {
  flex: none;
  align-self: stretch;
  width: var(--eval-w, 20px);
  /* 高度锁定为棋盘实际高度：--board-h 与棋盘同一份尺寸，
     即使棋盘所在区域被撑高，评估条也不会比棋盘更长。 */
  height: var(--board-h, auto);
  display: flex;
  /* 默认棋盘红方在下：红色从底部向上生长 */
  flex-direction: column-reverse;
  overflow: hidden;
  /* 左右圆角对称，避免视觉重心偏向棋盘一侧；与棋盘圆角保持一致 */
  border-radius: 6px;
  border: 1px solid var(--eval-track);
  background: var(--eval-track);
  /* 紧贴棋盘但留一条极细分界，不与木框粘连：评估条在棋盘左侧，
     分界线落在它自己的右缘 */
  box-shadow: 1px 0 0 var(--shadow-color);
}

/* 棋盘翻转后红方在上，评估条同步翻转 */
.eval-bar.flipped {
  flex-direction: column;
}

.eval-vbar__red {
  flex: none;
  width: 100%;
  background: var(--eval-red);
  transition: height 0.25s ease;
}

.eval-vbar__black {
  flex: 1 1 auto;
  width: 100%;
  background: var(--eval-track);
}
</style>
