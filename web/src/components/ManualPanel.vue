<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useGameStore } from "../stores/game";
import { useManualStore } from "../stores/manual";
import { useNavStore } from "../stores/nav";
import { useReviewStore, type GlyphTone } from "../stores/review";
import { useLiveReviewStore } from "../stores/liveReview";
import type { MoveBadge, MoveClass } from "../services/review";
import { toChineseNumerals } from "../utils/notation";

interface MoveGlyph {
  text: string;
  tone: GlyphTone;
}

interface MoveCell {
  text: string;
  remark: string | null;
  index: number | null;
  current: boolean;
  glyph: MoveGlyph | null;
}

interface MoveRow {
  no: number;
  red: MoveCell | null;
  black: MoveCell | null;
}

const manual = useManualStore();
const game = useGameStore();
const nav = useNavStore();
const review = useReviewStore();
const liveReview = useLiveReviewStore();
const listEl = ref<HTMLElement | null>(null);
const panelEl = ref<HTMLElement | null>(null);
const twoCol = ref(false);
const scrolling = ref(false);
let panelObserver: ResizeObserver | null = null;
let scrollTimer: number | null = null;

function onScroll() {
  scrolling.value = true;
  if (scrollTimer != null) window.clearTimeout(scrollTimer);
  scrollTimer = window.setTimeout(() => {
    scrolling.value = false;
    scrollTimer = null;
  }, 800);
}

onMounted(() => {
  if (!panelEl.value) return;
  panelObserver = new ResizeObserver(() => {
    twoCol.value = (panelEl.value?.clientWidth ?? 0) >= 520;
  });
  panelObserver.observe(panelEl.value);
});

onBeforeUnmount(() => {
  panelObserver?.disconnect();
  if (scrollTimer != null) window.clearTimeout(scrollTimer);
});

/** 损失档位在列表里的符号：与棋盘角标完全同一套 */
const CLASS_GLYPH: Record<MoveClass, MoveGlyph> = {
  best: { text: "★", tone: "good" },
  excellent: { text: "优", tone: "good" },
  good: { text: "✓", tone: "good" },
  inaccuracy: { text: "?!", tone: "warn" },
  mistake: { text: "?", tone: "bad" },
  blunder: { text: "??", tone: "bad" },
  missedWin: { text: "×", tone: "bad" }
};

/** 特殊标记压过损失档位：妙手的损失本来就可能很小 */
const BADGE_GLYPH: Record<MoveBadge, MoveGlyph> = {
  brilliant: { text: "!!", tone: "good" },
  great: { text: "!", tone: "good" },
  book: { text: "📖", tone: "book" },
  miss: { text: "×", tone: "bad" },
  slow: { text: "慢", tone: "warn" }
};

/**
 * 列表每一手都留评价：有复盘结果就用复盘档位（整盘都有，更准），
 * 否则用实时评分留下的记录。棋盘上只画最近一手，列表则一直显示。
 */
function listGlyph(ply: number): MoveGlyph | null {
  const item = review.at(ply);
  if (item) {
    if (item.badge) {
      const b = BADGE_GLYPH[item.badge];
      if (b) return b;
    }
    return CLASS_GLYPH[item.class] ?? null;
  }
  return liveReview.listGlyph(ply);
}

function toRows(
  items: { text: string; remark?: string | null }[],
  currentIndex: number,
  jumpable: boolean
): MoveRow[] {
  const cell = (k: number): MoveCell | null => {
    const item = items[k];
    if (!item) return null;
    return {
      text: item.text,
      remark: item.remark ?? null,
      index: jumpable ? k : null,
      current: k === currentIndex,
      glyph: jumpable ? listGlyph(k) : null
    };
  };
  const rows: MoveRow[] = [];
  for (let i = 0; i < items.length; i += 2) {
    rows.push({ no: i / 2 + 1, red: cell(i), black: cell(i + 1) });
  }
  return rows;
}

const moveCount = computed(() =>
  manual.open ? manual.nodes.length : manual.record.length
);

const rows = computed<MoveRow[]>(() =>
  toRows(
    manual.open
      ? manual.nodes.map((n) => ({
          // 记谱黑方用全角数字，界面统一显示为汉字；没有记谱时才退回引擎坐标。
          text: n.cn ? toChineseNumerals(n.cn) : n.mv,
          remark: n.remark
        }))
      : manual.record.map((cn) => ({ text: toChineseNumerals(cn) })),
    nav.cursor,
    true
  )
);

const startCurrent = computed(() => nav.cursor === -1);

// 棋谱中 1 步 = 红黑各走一手，与局势图横轴一致
const roundCount = computed(() => Math.ceil(moveCount.value / 2));
const stepText = computed(() =>
  nav.cursor < 0
    ? `开始 · 共 ${roundCount.value} 回合`
    : `第 ${Math.ceil((nav.cursor + 1) / 2)} / ${roundCount.value} 回合`
);

function jumpTo(cell: MoveCell | null) {
  if (!cell || cell.index === null) return;
  void nav.jump(cell.index);
}

function scrollCurrent() {
  listEl.value
    ?.querySelector<HTMLElement>(".current")
    ?.scrollIntoView({ block: "nearest" });
}

watch(
  () => game.historyVersion,
  () => {
    manual.notice = "";
    void manual.refreshRecord();
  },
  { immediate: true }
);

watch(() => nav.cursor, () => void nextTick(scrollCurrent));
watch(() => manual.record.length, () => void nextTick(scrollCurrent));
</script>

<template>
  <section ref="panelEl" class="manual-panel" :class="{ expanded: manual.open }">
    <header class="panel-head">
      <h2 class="panel-title">棋谱</h2>
      <span v-if="manual.open" class="file-name" :title="manual.path">
        {{ manual.fileName }}
      </span>
      <span v-if="moveCount > 0" class="step-count">{{ stepText }}</span>
      <button
        class="mini"
        type="button"
        :disabled="review.running || moveCount === 0"
        :title="review.running ? '正在逐手分析' : '按胜率损失逐手打标'"
        @click="review.start()"
      >
        {{ review.running ? `分析 ${review.progress}%` : "分析" }}
      </button>
      <button v-if="manual.open" class="mini" type="button" @click="manual.close()">
        关闭
      </button>
    </header>

    <template v-if="manual.open">
      <p v-if="manual.name || manual.metaLine" class="manual-meta">
        {{ manual.name }}<span v-if="manual.name && manual.metaLine"> · </span>{{ manual.metaLine }}
      </p>
    </template>

    <div
      ref="listEl"
      class="move-list"
      :class="{ 'two-col': twoCol, scrolling }"
      @scroll="onScroll"
    >
      <button
        class="start-row"
        :class="{ current: startCurrent, jumpable: moveCount > 0 }"
        type="button"
        @click="nav.jump(-1)"
      >
        <span class="start-line"></span>
        <span class="start-text">开始</span>
        <span class="start-line"></span>
      </button>
      <div v-for="row in rows" :key="row.no" class="move-row">
        <span class="move-no">{{ row.no }}.</span>
        <button
          v-if="row.red"
          class="move-cell red"
          :class="{ current: row.red.current, jumpable: moveCount > 0 }"
          type="button"
          @click="jumpTo(row.red)"
        >
          <span class="move-line">
            <span class="move-text">{{ row.red.text }}</span>
            <span v-if="row.red.glyph" class="move-glyph" :class="row.red.glyph.tone">
              {{ row.red.glyph.text }}
            </span>
          </span>
          <span v-if="row.red.remark" class="move-remark">{{ row.red.remark }}</span>
        </button>
        <span v-else class="move-cell"></span>
        <button
          v-if="row.black"
          class="move-cell"
          :class="{ current: row.black.current, jumpable: moveCount > 0 }"
          type="button"
          @click="jumpTo(row.black)"
        >
          <span class="move-line">
            <span class="move-text">{{ row.black.text }}</span>
            <span v-if="row.black.glyph" class="move-glyph" :class="row.black.glyph.tone">
              {{ row.black.glyph.text }}
            </span>
          </span>
          <span v-if="row.black.remark" class="move-remark">{{ row.black.remark }}</span>
        </button>
        <span v-else class="move-cell"></span>
      </div>
    </div>

    <p v-if="manual.error" class="panel-error">{{ manual.error }}</p>
    <p v-else-if="manual.notice" class="panel-hint">{{ manual.notice }}</p>
  </section>
</template>

<style scoped>
.manual-panel {
  flex: none;
  max-height: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
}

.manual-panel.expanded {
  height: 300px;
  max-height: 100%;
}

.panel-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.panel-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 1px;
}

.file-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--fg-dim);
}

.step-count {
  flex: none;
  font-size: 12px;
  color: var(--fg-dim);
  font-variant-numeric: tabular-nums;
}

.mini {
  padding: 3px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-elevated);
  color: var(--fg);
  font-size: 12px;
  cursor: pointer;
}

.mini:disabled {
  opacity: 0.45;
  cursor: default;
}

.manual-meta {
  margin: 0;
  font-size: 12px;
  color: var(--fg-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.move-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-auto-flow: row;
  align-content: start;
  gap: 2px 12px;
  padding-right: 2px;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
  transition: scrollbar-color 0.15s;
}

.move-list.two-col {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.move-list:hover,
.move-list.scrolling {
  scrollbar-color: var(--scrollbar-thumb) transparent;
}

.move-list::-webkit-scrollbar {
  width: 6px;
  background: transparent;
}

.move-list::-webkit-scrollbar-track {
  background: transparent;
}

.move-list::-webkit-scrollbar-thumb {
  border-radius: 3px;
  background: transparent;
}

.move-list:hover::-webkit-scrollbar-thumb,
.move-list.scrolling::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb);
}

.manual-panel:not(.expanded) .move-list {
  max-height: var(--manual-list-max, 168px);
}

.start-row {
  display: flex;
  align-items: center;
  gap: 8px;
  grid-column: 1 / -1;
  flex: none;
  padding: 2px 0;
  border: none;
  background: none;
  color: var(--fg-dim);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 2px;
  cursor: default;
}

.start-row.jumpable {
  cursor: pointer;
}

.start-row.jumpable:hover .start-text {
  color: var(--fg);
}

.start-row.current .start-text {
  color: var(--accent);
}

.start-line {
  flex: 1;
  height: 1px;
  background: var(--border);
}

.move-row {
  display: grid;
  grid-template-columns: 26px 1fr 1fr;
  gap: 2px 4px;
  align-items: center;
  flex: none;
}

.move-no {
  color: var(--fg-dim);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.move-cell {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  padding: 2px 7px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: none;
  color: var(--fg);
  font-size: 13px;
  font-weight: 600;
  text-align: left;
  cursor: default;
}

.move-cell.jumpable {
  cursor: pointer;
}

.move-cell.jumpable:hover {
  background: var(--bg-elevated);
}

.move-cell.current {
  border-color: var(--accent);
  background: var(--bg-active);
}

.move-cell.red .move-text {
  color: var(--danger-soft);
}

.move-line {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.move-glyph {
  flex: none;
  padding: 0 3px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 700;
  line-height: 1.5;
  color: #fff;
  letter-spacing: -0.2px;
}

.move-glyph.good {
  background: rgba(46, 158, 95, 0.9);
}

.move-glyph.warn {
  background: rgba(214, 137, 16, 0.9);
}

.move-glyph.bad {
  background: rgba(192, 57, 43, 0.9);
}

.move-glyph.book {
  background: rgba(74, 111, 165, 0.9);
}

.move-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.move-remark {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  font-weight: 400;
  color: var(--fg-dim);
}

.panel-hint {
  margin: 0;
  font-size: 12px;
  color: var(--fg-dim);
}

.panel-error {
  margin: 0;
  font-size: 12px;
  color: var(--warn);
}
</style>
