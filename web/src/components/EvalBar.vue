<script setup lang="ts">
import { computed } from "vue";
import { useEngineStore } from "../stores/engine";
import { useGameStore } from "../stores/game";
import { useNavStore } from "../stores/nav";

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
const redPercent = computed(() => {
  if (score.value == null) return 50;
  const cp = Math.max(-1000, Math.min(1000, score.value));
  return 100 / (1 + Math.exp(-cp / 400));
});

const title = computed(() => {
  if (score.value == null) return "局势均势";
  return score.value >= 0
    ? `红方优势 +${score.value}`
    : `黑方优势 +${Math.abs(score.value)}`;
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
  width: 12px;
  display: flex;
  /* 默认棋盘红方在下：红色从底部向上生长 */
  flex-direction: column-reverse;
  overflow: hidden;
  /* 左右圆角对称，避免视觉重心偏向棋盘一侧 */
  border-radius: 3px;
  border: 1px solid #6b7078;
  background: #6b7078;
  /* 紧贴棋盘但留一条极细分界，不与木框粘连 */
  box-shadow: 1px 0 0 rgba(0, 0, 0, 0.35);
}

/* 棋盘翻转后红方在上，评估条同步翻转 */
.eval-bar.flipped {
  flex-direction: column;
}

.eval-vbar__red {
  flex: none;
  width: 100%;
  background: #dc5e50;
  transition: height 0.25s ease;
}

.eval-vbar__black {
  flex: 1 1 auto;
  width: 100%;
  background: #6b7078;
}
</style>
