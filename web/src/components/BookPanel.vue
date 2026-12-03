<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useBookStore } from "../stores/book";
import { useGameStore } from "../stores/game";
import type { BookHit } from "../services/book";
import type { MasterHit } from "../stores/book";
import { toChineseNumerals } from "../utils/notation";

const book = useBookStore();
const game = useGameStore();
const tab = ref<"cloud" | "master">("cloud");
const listEl = ref<HTMLElement | null>(null);
const scrolling = ref(false);
const masterListOpen = ref(false);
const masterListMove = ref<string | null>(null);
const masterListName = ref("");
let scrollTimer: number | null = null;

function onScroll() {
  scrolling.value = true;
  if (scrollTimer != null) window.clearTimeout(scrollTimer);
  scrollTimer = window.setTimeout(() => {
    scrolling.value = false;
    scrollTimer = null;
  }, 800);
}

onBeforeUnmount(() => {
  if (scrollTimer != null) window.clearTimeout(scrollTimer);
});

const emptyText = computed(() => {
  if (!book.ready) return "加载中…";
  if (!book.settings.enabled) return "云库已关闭";
  if (book.loading) return "查询中…";
  return "当前局面无库招";
});

// 表头只在有内容时显示：云库的分数列恒为红方视角（悬停提示里说明），
// 标题保持中性的“评分”，空局面时不再留一行孤立的表头。
const colsText = computed(() => {
  if (tab.value === "cloud") return book.hits.length ? "评分" : "";
  return masterListOpen.value ? "对局列表" : "红胜 / 和 / 黑胜";
});

const colsTitle = computed(() =>
  tab.value === "cloud"
    ? "云库分数以红方视角计算：正数红方占优，负数黑方占优，?? 为云库尚未评估"
    : ""
);

type ScoreSide = "red" | "black" | "even" | "unknown";

/** 分数按阵营着色：红优红胶囊、黑优黑胶囊，0 与未知走中性色，避免只看数字看不出谁占优。 */
function scoreView(hit: BookHit): { text: string; side: ScoreSide } {
  if (hit.scoreUnknown) return { text: "??", side: "unknown" };
  if (hit.score > 0) return { text: `+${hit.score}`, side: "red" };
  if (hit.score < 0) return { text: String(hit.score), side: "black" };
  return { text: "0", side: "even" };
}

const cloudRows = computed(() =>
  book.hits.map((hit, i) => ({ hit, no: i + 1, score: scoreView(hit) }))
);

const masterTotalPages = computed(() =>
  Math.max(1, Math.ceil(book.masterTotal / book.masterGamesPageSize))
);

const resultText: Record<string, string> = {
  red: "红胜",
  draw: "和",
  black: "黑胜",
  unknown: "结果不详"
};

function formatCount(n: number): string {
  return String(Math.max(0, Math.floor(n || 0))).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    ","
  );
}

onMounted(() => {
  void book.init();
});

watch(
  () => [game.fen, game.history.length, book.ready, book.settings.enabled] as const,
  () => {
    void book.refresh(game.fen, game.history);
  },
  { immediate: true }
);

watch(
  [tab, () => game.fen],
  () => {
    masterListOpen.value = false;
    masterListMove.value = null;
    masterListName.value = "";
    if (tab.value === "master") void book.refreshMaster(game.fen);
  },
  { immediate: true }
);

/** 连点保护：避免双击被当成两次单击，连着走两手 */
let lastPlayAt = 0;

async function playMove(mv: string) {
  if (!game.ready) return;
  if (game.gameOver) {
    game.message = "对局已结束";
    return;
  }
  if (game.replayMode) {
    game.message = "正在浏览棋谱，退出打谱后才能走子";
    return;
  }
  if (game.enginePlays(game.turn)) {
    game.message = "当前轮到引擎走子";
    return;
  }
  const now = Date.now();
  if (now - lastPlayAt < 300) return;
  lastPlayAt = now;
  const ok = await game.playEngineMove(mv);
  if (!ok) game.message = "这步在当前位置走不通";
}

function playHit(hit: BookHit) {
  void playMove(hit.mv);
}

function playMasterHit(hit: MasterHit) {
  void playMove(hit.mv);
}

function openMasterList(move: string | null, name = "") {
  masterListMove.value = move;
  masterListName.value = name;
  masterListOpen.value = true;
  void book.loadMasterGames(game.fen, move, 1);
}

function closeMasterList() {
  masterListOpen.value = false;
}

function gotoMasterPage(page: number) {
  const target = Math.max(1, Math.min(page, masterTotalPages.value));
  void book.loadMasterGames(game.fen, masterListMove.value, target);
}

function switchTab(next: "cloud" | "master") {
  tab.value = next;
}
</script>

<template>
  <section class="book-panel">
    <header class="panel-head">
      <div class="tabs">
        <button
          class="tab"
          :class="{ active: tab === 'cloud' }"
          type="button"
          @click="switchTab('cloud')"
        >
          云库
        </button>
        <button
          class="tab"
          :class="{ active: tab === 'master' }"
          type="button"
          @click="switchTab('master')"
        >
          大师谱
        </button>
      </div>
      <span class="cols" :class="{ 'cols-score': tab === 'cloud' }" :title="colsTitle">
        {{ colsText }}
      </span>
    </header>

    <div
      ref="listEl"
      class="book-hits"
      :class="{ scrolling }"
      @scroll="onScroll"
    >
      <template v-if="tab === 'cloud'">
        <article
          v-for="row in cloudRows"
          :key="`${row.hit.mv}-${row.no}`"
          class="hit"
          role="button"
          tabindex="0"
          :title="`单击直接走这一步${row.hit.note ? `\n${row.hit.note}` : ''}\n${row.hit.source}`"
          @click="playHit(row.hit)"
          @keydown.enter.prevent="playHit(row.hit)"
        >
          <span class="hit-no">{{ row.no }}.</span>
          <span class="hit-move">{{ toChineseNumerals(row.hit.cn) }}</span>
          <span class="hit-score" :class="`is-${row.score.side}`">
            {{ row.score.text }}
          </span>
        </article>
        <p v-if="book.error" class="panel-error">{{ book.error }}</p>
        <p v-else-if="!book.hits.length" class="panel-hint">{{ emptyText }}</p>
      </template>

      <template v-else-if="masterListOpen">
        <button class="master-back" type="button" @click="closeMasterList">
          ‹ 返回着法
        </button>
        <p class="master-list-title">
          {{ masterListName ? `${toChineseNumerals(masterListName)} · ` : "" }}对局
          {{ formatCount(book.masterTotal) }} 盘
        </p>
        <p v-if="book.masterGamesLoading" class="panel-hint">加载中…</p>
        <p v-else-if="book.masterGamesError" class="panel-error">
          {{ book.masterGamesError }}
        </p>
        <p v-else-if="!book.masterGames.length" class="panel-hint">
          当前局面无大师对局
        </p>
        <template v-else>
          <article
            v-for="(row, i) in book.masterGames"
            :key="`${row.recordId}-${i}`"
            class="master-game"
          >
            <div class="master-game-top">
              <span class="master-game-players">{{ row.players }}</span>
              <span class="master-game-result" :class="`is-${row.result}`">
                {{ resultText[row.result] }}
              </span>
            </div>
            <span v-if="row.sub" class="master-game-sub">{{ row.sub }}</span>
          </article>
        </template>
        <div class="master-pager">
          <button
            type="button"
            :disabled="book.masterGamesLoading || book.masterGamesPage <= 1"
            @click="gotoMasterPage(book.masterGamesPage - 1)"
          >
            上一页
          </button>
          <span>{{ book.masterGamesPage }} / {{ masterTotalPages }}</span>
          <button
            type="button"
            :disabled="
              book.masterGamesLoading || book.masterGamesPage >= masterTotalPages
            "
            @click="gotoMasterPage(book.masterGamesPage + 1)"
          >
            下一页
          </button>
        </div>
      </template>

      <template v-else>
        <p v-if="book.masterLoading && !book.masterHits.length" class="panel-hint">
          大师谱查询中…
        </p>
        <p v-else-if="book.masterError" class="panel-error">
          {{ book.masterError }}
        </p>
        <p v-else-if="!book.masterHits.length" class="panel-hint">
          当前局面无大师谱
        </p>
        <article
          v-for="(hit, i) in book.masterHits"
          :key="`${hit.mv}-${i}`"
          class="master-hit"
          :title="`${hit.mv} · ${formatCount(hit.games)} 盘`"
          @click="playMasterHit(hit)"
        >
          <div class="master-hit-top">
            <span class="master-hit-name">{{ toChineseNumerals(hit.cn) }}</span>
            <span class="master-hit-count" @click.stop="openMasterList(hit.mv, hit.cn)">
              {{ formatCount(hit.games) }} 盘 ›
            </span>
          </div>
          <div class="master-hit-results">
            <span class="result-red">红 {{ hit.bar.red }}%</span>
            <span class="result-draw">和 {{ hit.bar.draw }}%</span>
            <span class="result-black">黑 {{ hit.bar.black }}%</span>
          </div>
          <div class="master-hit-bar">
            <i
              v-if="hit.bar.red > 0"
              class="bar-red"
              :style="{ flexGrow: hit.bar.red }"
            ></i>
            <i
              v-if="hit.bar.draw > 0"
              class="bar-draw"
              :style="{ flexGrow: hit.bar.draw }"
            ></i>
            <i
              v-if="hit.bar.black > 0"
              class="bar-black"
              :style="{ flexGrow: hit.bar.black }"
            ></i>
          </div>
        </article>
        <button
          v-if="book.masterTotal > 0"
          class="all-games"
          type="button"
          @click="openMasterList(null)"
        >
          全部对局 ›
        </button>
      </template>
    </div>
  </section>
</template>

<style scoped>
.book-panel {
  flex: 1 1 200px;
  min-height: 100px;
  max-height: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
}

.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 8px;
  background: var(--bg-sunken);
}

.tab {
  padding: 5px 12px;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--fg-dim);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.tab.active {
  background: var(--bg-panel);
  color: var(--link-fg);
}

.cols {
  font-size: 12px;
  color: var(--fg-dim);
  white-space: nowrap;
}

/* 云库表头右对齐到分数列，避免表头那句死文本挤在一起又对不上列 */
.cols-score {
  padding-right: 10px;
  text-align: right;
  letter-spacing: 0.5px;
}

.book-hits {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-right: 2px;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}

.book-hits:hover,
.book-hits.scrolling {
  scrollbar-color: var(--scrollbar-thumb) transparent;
}

.book-hits::-webkit-scrollbar {
  width: 6px;
  background: transparent;
}

.book-hits::-webkit-scrollbar-track {
  background: transparent;
}

.book-hits::-webkit-scrollbar-thumb {
  border-radius: 3px;
  background: transparent;
}

.book-hits:hover::-webkit-scrollbar-thumb,
.book-hits.scrolling::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb);
}

.hit {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--bg-sunken);
  cursor: pointer;
}

.hit:hover {
  background: var(--bg-elevated);
}

.hit:focus-visible {
  outline: 1px solid var(--border-strong);
  outline-offset: 1px;
}

.hit-no {
  flex: none;
  width: 22px;
  color: var(--fg-dim);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.hit-move {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--link-fg);
  font-size: 15px;
}

.hit-score {
  flex: none;
  min-width: 46px;
  padding: 4px 12px;
  border-radius: 12px;
  background: var(--chip-bg);
  color: var(--chip-fg);
  font-size: 13px;
  font-weight: 600;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

/* 与引擎面板一致：胶囊底色随阵营，红优偏红、黑优偏黑、均势与未知走中性色 */
.hit-score.is-red {
  color: var(--side-red);
  background: var(--score-red-bg);
}

.hit-score.is-black {
  color: var(--side-black);
  background: var(--score-black-bg);
}

.hit-score.is-even,
.hit-score.is-unknown {
  color: var(--fg-dim);
  background: var(--score-even-bg);
}

.master-hit {
  padding: 7px 10px 6px;
  border-radius: 8px;
  cursor: pointer;
}

.master-hit:hover {
  background: var(--bg-elevated);
}

.master-hit-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  line-height: 20px;
}

.master-hit-name {
  min-width: 0;
  color: var(--fg-strong);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.master-hit-count {
  flex: none;
  color: var(--link-fg);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.master-hit-results {
  display: flex;
  justify-content: space-between;
  gap: 4px;
  margin: 2px 0 4px;
  color: var(--fg-dim);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.result-red {
  color: var(--danger);
  font-weight: 600;
}

.result-draw {
  color: var(--fg-dim);
}

.result-black {
  color: var(--fg-strong);
  font-weight: 600;
}

.master-hit-bar {
  display: flex;
  gap: 1px;
  height: 4px;
  border-radius: 2px;
  overflow: hidden;
  background: var(--bg-panel);
}

.master-hit-bar i {
  min-width: 0;
  flex-basis: 0;
}

.bar-red {
  background: var(--danger);
}

.bar-draw {
  background: var(--fg-dim);
  opacity: 0.7;
}

.bar-black {
  background: var(--bar-black);
}

.all-games,
.master-back {
  align-self: flex-start;
  border: none;
  background: none;
  color: var(--link-fg);
  font-size: 13px;
  cursor: pointer;
  padding: 6px 0;
}

.master-back {
  font-size: 14px;
}

.master-list-title {
  margin: 0;
  color: var(--fg-dim);
  font-size: 12px;
}

.master-game {
  padding: 8px 4px;
  border-bottom: 1px solid var(--divider);
}

.master-game-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.master-game-players {
  min-width: 0;
  color: var(--fg-strong);
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.master-game-result {
  flex: none;
  color: var(--fg-dim);
  font-size: 12px;
}

.master-game-result.is-red {
  color: var(--danger);
}

.master-game-result.is-black {
  color: var(--fg-strong);
  font-weight: 600;
}

.master-game-sub {
  display: block;
  margin-top: 2px;
  color: var(--fg-dim);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.master-pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 6px;
  color: var(--fg-dim);
  font-size: 12px;
}

.master-pager button {
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-sunken);
  color: var(--fg-strong);
  padding: 4px 10px;
  font-size: 12px;
  cursor: pointer;
}

.master-pager button:disabled {
  opacity: 0.45;
  cursor: default;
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
