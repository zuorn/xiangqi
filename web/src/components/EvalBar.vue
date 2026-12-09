<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useEngineStore } from "../stores/engine";
import { useGameStore } from "../stores/game";
import { useNavStore } from "../stores/nav";
import { isMateScore } from "../utils/score";

const game = useGameStore();
const nav = useNavStore();
const engine = useEngineStore();

/**
 * 评估条显示的分数。规则：
 * 1. 只有「全新一局、从没算出过分」时才回到默认白；
 * 2. 一旦有过分数就一直保留，等下一个分数直接替换；
 * 3. 每走一步引擎都会重启并把 lastScore 清空，这段空窗期绝不能回落成白，
 *    否则条子会一闪一闪地清空。
 */
const score = ref<number | null>(null);

watch(
  () => [
    game.scores.join(","),
    nav.cursor,
    engine.lastScore,
    engine.analyzing,
    nav.atEnd,
    game.history.length,
    game.scores.length,
  ],
  () => {
    // 与局势图、棋谱共用当前步：scores 下标 0 为初始局面，第 k 步对应下标 k。
    const index = Math.max(0, Math.min(game.scores.length - 1, nav.cursor + 1));
    const current = game.scores[index] ?? null;
    if (current != null) {
      score.value = current;
      return;
    }
    // 该步还没出分（刚走完一步、引擎在重算）：先拿引擎最新一次顶着
    if (nav.atEnd && engine.lastScore != null) {
      score.value = engine.lastScore;
      return;
    }
    // 真正的新局且没任何评估 → 默认白
    const fresh = game.history.length === 0 && game.scores.length <= 1;
    if (fresh && game.scores[0] == null) score.value = null;
    // 其余情况（该步还没算出来）保持上一次的分数
  },
  { immediate: true }
);

// xiangqiai.com eval-vbar 逻辑：chess.com 风格压缩映射
// red% = 100 / (1 + exp(-score / 400))，+50 分约 53.15%
// 绝杀必须画满：绝杀分是大整数哨兵，若继续走压缩映射会被夹到 ±1000 只能到 92.4%。
const redPercent = computed(() => {
  const s = score.value;
  // 还没出评分：不打红条，整条走中性白（和参考站默认态一致），
  // 否则会出现一半红一半黑的「假均势」，容易被误读成已经评估过。
  if (s == null) return 0;
  if (isMateScore(s)) return s > 0 ? 100 : 0;
  const cp = Math.max(-1000, Math.min(1000, s));
  return 100 / (1 + Math.exp(-cp / 400));
});

/** 无评分 = 中性态：整条白 */
const neutral = computed(() => score.value == null);

const title = computed(() => {
  const s = score.value;
  if (s == null) return "还没有评估结果";
  if (isMateScore(s)) return s > 0 ? "红方绝杀" : "黑方绝杀";
  return s >= 0 ? `红方优势 +${s}` : `黑方优势 +${Math.abs(s)}`;
});
</script>

<template>
  <div
    class="eval-bar"
    :class="{ flipped: game.flipped, neutral }"
    :title="title"
    aria-hidden="true"
  >
    <div class="eval-vbar__red" :style="{ height: `${redPercent}%` }"></div>
    <div class="eval-vbar__black"></div>
  </div>
</template>

<style scoped>
.eval-bar {
  position: relative;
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

/* 无评分：整条取棋盘最外圈的边框色（--board-frame 由棋盘采样注入），
   跟棋盘木框连成一片，不再是中间纸面色 */
.eval-bar.neutral {
  border-color: var(--board-frame, var(--board-bg, var(--eval-neutral)));
  background: var(--board-frame, var(--board-bg, var(--eval-neutral)));
}

.eval-bar.neutral .eval-vbar__red,
.eval-bar.neutral .eval-vbar__black {
  background: var(--board-frame, var(--board-bg, var(--eval-neutral)));
}

/* 中线：不顶到两端，留出内边距；取棋盘河界字（RCHESS）的颜色，随主题动态变化 */
.eval-bar.neutral::after {
  content: "";
  position: absolute;
  top: 12px;
  bottom: 12px;
  left: 50%;
  width: 3px;
  transform: translateX(-50%);
  background: var(--eval-neutral-line);
  background: var(--board-river, var(--eval-neutral-line));
  pointer-events: none;
}
</style>
