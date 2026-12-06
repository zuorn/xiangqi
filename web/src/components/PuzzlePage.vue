<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import ChessBoardCanvas from "./ChessBoardCanvas.vue";
import { useSettingsStore } from "../stores/settings";
import {
  TAG_HINTS,
  mateLabel,
  usePuzzleStore
} from "../stores/puzzle";
import { toChineseNumerals } from "../utils/notation";

const puzzle = usePuzzleStore();
const prefs = useSettingsStore();

const tab = ref<"list" | "themes">("list");
const shaking = ref(false);
let shakeTimer: number | null = null;

const current = computed(() => puzzle.current);
const attackerSide = computed(() => (current.value?.side === "black" ? "black" : "red"));
const isSolved = computed(() => puzzle.status === "solved");
const boardSelected = computed(() =>
  puzzle.selected ?? (puzzle.hintLevel > 0 ? puzzle.hintFrom : null)
);
const boardFlipped = computed(() => attackerSide.value === "black");

/** 进攻方已经走到第几步（对方应着也算一手） */
const attackerStep = computed(() => Math.floor(puzzle.stepIndex / 2) + 1);
const progressText = computed(() => {
  if (!current.value) return "";
  if (isSolved.value) return "已解出";
  return `第 ${Math.min(attackerStep.value, current.value.mate)} 步 / 共 ${current.value.mate} 步`;
});

const solvedPercent = computed(() =>
  puzzle.totalCount ? Math.min(100, (puzzle.solvedCount / puzzle.totalCount) * 100) : 0
);

const filteredEmpty = computed(() => puzzle.filtered.length === 0);

const messageTone = computed(() => {
  if (puzzle.status === "solved") return "is-solved";
  if (puzzle.message.includes("不是") || puzzle.message.includes("走不通")) return "is-warn";
  return "";
});

onMounted(() => {
  puzzle.loadFirst();
});

onBeforeUnmount(() => {
  // 题目状态留着，切走再切回来还是同一盘；应着计时器继续跑完即可
  if (shakeTimer != null) window.clearTimeout(shakeTimer);
});

watch(
  () => puzzle.shake,
  () => {
    shaking.value = true;
    if (shakeTimer != null) window.clearTimeout(shakeTimer);
    shakeTimer = window.setTimeout(() => {
      shaking.value = false;
      shakeTimer = null;
    }, 560);
  }
);

function onCell(x: number, y: number) {
  void puzzle.click(x, y);
}

function pickTheme(tag: string) {
  puzzle.setTag(puzzle.tagFilter === tag ? null : tag);
  tab.value = "list";
}

function setMate(mate: number | null) {
  puzzle.setMate(mate);
}

function tagLine(tags: string[]): string {
  return tags.length ? tags.join(" · ") : "杀法";
}
</script>

<template>
  <section class="puzzle-page" aria-label="题库">
    <header class="pz-head">
      <div class="pz-heading">
        <h1 class="pz-title">题库</h1>
        <p class="pz-sub">杀法练习 · 每题只有一条连将杀路，答案经规则内核逐着校验</p>
      </div>

      <div class="pz-stats">
        <div class="pz-stat">
          <b>{{ puzzle.solvedCount }}</b>
          <span>已解 / {{ puzzle.totalCount }}</span>
        </div>
        <div class="pz-stat">
          <b>{{ puzzle.stats.streak }}</b>
          <span>连胜 · 最佳 {{ puzzle.stats.best }}</span>
        </div>
        <div class="pz-stat">
          <b>{{ puzzle.stats.score }}</b>
          <span>积分</span>
        </div>
      </div>

      <div class="pz-head-actions">
        <button class="pz-btn" type="button" @click="puzzle.loadDaily()">
          每日一题
        </button>
        <button class="pz-btn" type="button" @click="puzzle.random()">随机一题</button>
      </div>

      <div class="pz-progress-track" :title="`已解 ${puzzle.solvedCount} / ${puzzle.totalCount}`">
        <span :style="{ width: `${solvedPercent}%` }"></span>
      </div>
    </header>

    <div class="pz-body">
      <section class="pz-main">
        <div class="board-col pz-board-col">
          <div class="board-area pz-board-area" :class="{ 'is-shaking': shaking }">
            <ChessBoardCanvas
              v-if="current && puzzle.rows.length"
              :rows="puzzle.rows"
              :selected="boardSelected"
              :last-step="puzzle.lastStep"
              :flipped="boardFlipped"
              :tips="[]"
              :animate-speed="prefs.board.animateSpeed"
              :last-move-mark="prefs.board.lastMoveMark"
              :selection-style="prefs.board.selectionStyle"
              :show-threat="false"
              :show-coords="prefs.board.coords"
              :threatened="[]"
              :ring-speed="prefs.board.ringSpeed"
              :halo-strength="prefs.board.haloStrength"
              :halo-width="prefs.board.haloWidth"
              :board-skin="prefs.skin.board"
              :piece-skin="prefs.skin.piece"
              @cellClick="onCell"
            />
            <p v-else class="pz-empty-board">正在摆好题面…</p>
          </div>
        </div>

        <div class="pz-hud">
          <div class="pz-hud-head">
            <span class="pz-chip pz-chip--side" :class="`is-${attackerSide}`">
              {{ attackerSide === "red" ? "红方先行" : "黑方先行" }}
            </span>
            <span class="pz-chip">{{ current ? mateLabel(current.mate) : "—" }}</span>
            <span class="pz-chip pz-chip--tags">{{ current ? tagLine(current.tags) : "" }}</span>
            <span class="pz-progress">{{ progressText }}</span>
          </div>

          <p class="pz-message" :class="messageTone">{{ puzzle.message }}</p>

          <div class="pz-controls">
            <button
              class="pz-btn"
              type="button"
              :disabled="!current || isSolved"
              :title="puzzle.hintLevel === 0 ? '提示该动哪枚棋子' : '再点一次：直接给出着法'"
              @click="puzzle.hint()"
            >
              提示
            </button>
            <button
              class="pz-btn"
              type="button"
              :disabled="!current"
              title="从题面重新开始"
              @click="puzzle.retry()"
            >
              重来
            </button>
            <button class="pz-btn pz-btn--primary" type="button" @click="puzzle.next()">
              {{ isSolved ? "下一题" : "换一题" }}
            </button>
          </div>

          <div v-if="puzzle.solutionLines.length" class="pz-solution">
            <span class="pz-solution-label">参考解法</span>
            <span class="pz-solution-moves">{{ toChineseNumerals(puzzle.solutionLines.join("　")) }}</span>
          </div>
        </div>
      </section>

      <aside class="pz-side">
        <div class="pz-tabs" role="tablist">
          <button
            class="pz-tab"
            type="button"
            :class="{ active: tab === 'list' }"
            @click="tab = 'list'"
          >
            题目
          </button>
          <button
            class="pz-tab"
            type="button"
            :class="{ active: tab === 'themes' }"
            @click="tab = 'themes'"
          >
            主题
          </button>
          <span class="pz-count">{{ puzzle.filtered.length }} 题</span>
        </div>

        <template v-if="tab === 'list'">
          <div class="pz-seg">
            <button
              type="button"
              :class="{ active: puzzle.mateFilter == null }"
              @click="setMate(null)"
            >
              全部
            </button>
            <button
              v-for="item in puzzle.mateCounts"
              :key="item.mate"
              type="button"
              :class="{ active: puzzle.mateFilter === item.mate }"
              @click="setMate(item.mate)"
            >
              {{ item.mate === 1 ? "一步" : item.mate === 2 ? "两步" : "三步" }} {{ item.count }}
            </button>
          </div>

          <div class="pz-chips">
            <button
              class="pz-chip-btn"
              type="button"
              :class="{ active: puzzle.tagFilter == null }"
              @click="puzzle.setTag(null)"
            >
              全部主题
            </button>
            <button
              v-for="item in puzzle.tagCounts"
              :key="item.tag"
              class="pz-chip-btn"
              type="button"
              :class="{ active: puzzle.tagFilter === item.tag }"
              :title="TAG_HINTS[item.tag] ?? item.tag"
              @click="puzzle.setTag(puzzle.tagFilter === item.tag ? null : item.tag)"
            >
              {{ item.tag }} {{ item.count }}
            </button>
          </div>

          <div class="pz-list" role="list">
            <button
              v-for="item in puzzle.filtered"
              :key="item.id"
              class="pz-item"
              type="button"
              role="listitem"
              :class="{
                active: current?.id === item.id,
                solved: puzzle.stats.solved.includes(item.id)
              }"
              :title="`${mateLabel(item.mate)} · ${tagLine(item.tags)}`"
              @click="puzzle.load(item.id)"
            >
              <span class="pz-item-no">#{{ item.id.slice(1) }}</span>
              <span class="pz-item-name">{{ tagLine(item.tags) }}</span>
              <span class="pz-item-badge">{{ item.mate }} 步</span>
              <span class="pz-item-done">{{ puzzle.stats.solved.includes(item.id) ? "✓" : "" }}</span>
            </button>
            <p v-if="filteredEmpty" class="pz-empty">这个筛选下还没有题目</p>
          </div>
        </template>

        <template v-else>
          <div class="pz-themes">
            <button
              v-for="item in puzzle.tagCounts"
              :key="item.tag"
              class="pz-theme"
              type="button"
              :class="{ active: puzzle.tagFilter === item.tag }"
              @click="pickTheme(item.tag)"
            >
              <span class="pz-theme-top">
                <span class="pz-theme-name">{{ item.tag }}</span>
                <span class="pz-theme-count">{{ item.count }}</span>
              </span>
              <span class="pz-theme-hint">{{ TAG_HINTS[item.tag] ?? "连将杀法练习" }}</span>
            </button>
          </div>
          <p class="pz-themes-note">
            主题由终局特征自动归类（谁将军、双将、双帅照面等），不是人工贴标签。
          </p>
        </template>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.puzzle-page {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: var(--fg);
}

/* ---------------- 顶部 ---------------- */

.pz-head {
  position: relative;
  flex: none;
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  padding: 10px 16px 15px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
}

/* 顶栏底部一条细进度线：已解 / 总数，不占横向空间 */
.pz-progress-track {
  position: absolute;
  left: 16px;
  right: 16px;
  bottom: 6px;
  height: 2px;
  border-radius: 1px;
  background: var(--divider);
  overflow: hidden;
}

.pz-progress-track > span {
  display: block;
  height: 100%;
  background: rgba(var(--state-blue-rgb), 0.85);
  transition: width 0.2s ease;
}

.pz-heading {
  min-width: 200px;
  flex: 1 1 240px;
}

.pz-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: 1px;
  color: var(--fg-strong);
}

.pz-sub {
  margin: 3px 0 0;
  font-size: 11.5px;
  color: var(--fg-dim);
}

.pz-stats {
  display: flex;
  align-items: stretch;
  flex: none;
}

.pz-stat {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  min-width: 74px;
  padding: 0 14px;
  border-left: 1px solid var(--divider);
}

.pz-stat b {
  font-size: 17px;
  line-height: 1.25;
  color: var(--fg-strong);
  font-variant-numeric: tabular-nums;
}

.pz-stat span {
  font-size: 11px;
  color: var(--fg-dim);
  white-space: nowrap;
}

.pz-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

/* ---------------- 通用按钮 ---------------- */

.pz-btn {
  padding: 6px 12px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--fg-strong);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}

.pz-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}

.pz-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.pz-btn--primary {
  border-color: rgba(var(--state-blue-rgb), 0.55);
  background: linear-gradient(
    180deg,
    rgba(var(--state-blue-rgb), 0.24),
    rgba(var(--state-blue-rgb), 0.08)
  );
  color: var(--state-blue-fg);
  font-weight: 600;
}

.pz-btn--primary:hover:not(:disabled) {
  border-color: rgba(var(--state-blue-rgb), 0.8);
  background: linear-gradient(
    180deg,
    rgba(var(--state-blue-rgb), 0.32),
    rgba(var(--state-blue-rgb), 0.12)
  );
}

/* ---------------- 主体 ---------------- */

.pz-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  gap: 8px;
}

.pz-main {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* 棋盘列：高度全部交给棋盘自适应，底部留一点呼吸感 */
.pz-board-col {
  flex: 1 1 auto;
  min-height: 0;
  align-items: center;
  justify-content: center;
  padding: 0 12px 12px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
}

.pz-board-area {
  justify-content: center;
  align-items: center;
}

.pz-empty-board {
  margin: 0;
  color: var(--fg-dim);
  font-size: 13px;
}

/* 走错时整块棋盘抖一下：只动位移，不做缩放，避免棋盘尺寸抖动 */
@keyframes pz-shake {
  0%,
  100% {
    transform: translateX(0);
  }
  18% {
    transform: translateX(-5px);
  }
  38% {
    transform: translateX(4px);
  }
  58% {
    transform: translateX(-3px);
  }
  78% {
    transform: translateX(2px);
  }
}

.pz-board-area.is-shaking {
  animation: pz-shake 0.5s ease-in-out;
}

/* ---------------- 题面信息 ---------------- */

.pz-hud {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 14px 11px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
}

.pz-hud-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.pz-chip {
  flex: none;
  padding: 3px 9px;
  border-radius: 10px;
  background: var(--bg-sunken);
  color: var(--fg-dim);
  font-size: 11.5px;
  white-space: nowrap;
}

.pz-chip--side {
  font-weight: 600;
}

.pz-chip--side.is-red {
  background: var(--score-red-bg);
  color: var(--side-red);
}

.pz-chip--side.is-black {
  background: var(--score-black-bg);
  color: var(--side-black);
}

.pz-chip--tags {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--chip-fg);
  background: var(--chip-bg);
}

.pz-progress {
  margin-left: auto;
  flex: none;
  color: var(--fg-dim);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.pz-message {
  margin: 0;
  min-height: 18px;
  color: var(--fg);
  font-size: 13px;
}

.pz-message.is-solved {
  color: var(--state-cyan-fg);
  font-weight: 600;
}

.pz-message.is-warn {
  color: var(--warn);
}

.pz-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pz-solution {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 5px 10px 6px;
  border-radius: 7px;
  background: var(--bg-sunken);
  border: 1px solid var(--divider);
  font-size: 12.5px;
  line-height: 1.6;
  font-variant-numeric: tabular-nums;
}

.pz-solution-label {
  flex: none;
  color: var(--fg-dim);
  font-size: 11.5px;
}

.pz-solution-moves {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--link-fg);
}

/* ---------------- 右侧题库 ---------------- */

.pz-side {
  flex: 0 0 300px;
  width: 300px;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
}

.pz-tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
  padding: 3px;
  border-radius: 8px;
  background: var(--bg-sunken);
}

.pz-tab {
  padding: 5px 14px;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--fg-dim);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

.pz-tab.active {
  background: var(--bg-panel);
  color: var(--link-fg);
}

.pz-count {
  margin-left: auto;
  padding-right: 4px;
  color: var(--fg-dim);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.pz-seg {
  display: flex;
  gap: 2px;
  flex: none;
  padding: 3px;
  border-radius: 7px;
  background: var(--bg-sunken);
}

.pz-seg button {
  flex: 1;
  padding: 4px 6px;
  border: none;
  border-radius: 5px;
  background: none;
  color: var(--fg-dim);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}

.pz-seg button.active {
  background: var(--bg-elevated);
  color: var(--fg-strong);
  font-weight: 600;
}

.pz-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  flex: none;
  max-height: 74px;
  overflow-y: auto;
  padding-right: 2px;
  scrollbar-width: thin;
}

.pz-chip-btn {
  padding: 3px 8px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--fg-dim);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}

.pz-chip-btn:hover {
  border-color: var(--border-strong);
  color: var(--fg);
}

.pz-chip-btn.active {
  border-color: rgba(var(--state-blue-rgb), 0.6);
  background: rgba(var(--state-blue-rgb), 0.14);
  color: var(--state-blue-fg);
}

.pz-list {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
  overflow-y: auto;
  padding-right: 2px;
  scrollbar-width: thin;
  scrollbar-color: var(--scrollbar-thumb) transparent;
}

.pz-item {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 8px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: var(--bg-sunken);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease;
}

.pz-item:hover {
  background: var(--bg-hover);
}

.pz-item.active {
  border-color: rgba(var(--state-blue-rgb), 0.55);
  background: linear-gradient(
    90deg,
    rgba(var(--state-blue-rgb), 0.18),
    rgba(var(--state-blue-rgb), 0.05)
  );
}

.pz-item-no {
  flex: none;
  width: 32px;
  color: var(--fg-dim);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.pz-item-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-strong);
  font-size: 12.5px;
}

.pz-item-badge {
  flex: none;
  padding: 2px 7px;
  border-radius: 9px;
  background: var(--chip-bg);
  color: var(--chip-fg);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}

.pz-item-done {
  flex: none;
  width: 12px;
  text-align: center;
  color: var(--state-cyan-fg);
  font-size: 12px;
}

.pz-item.solved .pz-item-no {
  color: var(--state-cyan-fg);
}

.pz-empty {
  margin: 6px 2px;
  color: var(--fg-dim);
  font-size: 12px;
}

/* ---------------- 主题格子 ---------------- */

.pz-themes {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  align-content: start;
  overflow-y: auto;
  padding-right: 2px;
  scrollbar-width: thin;
}

.pz-theme {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 9px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: var(--bg-sunken);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.pz-theme:hover {
  background: var(--bg-elevated);
  border-color: var(--border);
}

.pz-theme.active {
  border-color: rgba(var(--state-blue-rgb), 0.55);
  background: rgba(var(--state-blue-rgb), 0.12);
}

.pz-theme-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}

.pz-theme-name {
  color: var(--fg-strong);
  font-size: 13px;
  font-weight: 600;
}

.pz-theme-count {
  flex: none;
  color: var(--link-fg);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.pz-theme-hint {
  color: var(--fg-dim);
  font-size: 10.5px;
  line-height: 1.45;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.pz-themes-note {
  margin: 0;
  flex: none;
  color: var(--fg-dim);
  font-size: 11px;
  line-height: 1.5;
}
</style>
