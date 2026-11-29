<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useBookStore } from "../stores/book";
import { useGameStore } from "../stores/game";
import type { BookHit } from "../services/book";
import type { MasterHit } from "../stores/book";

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

const colsText = computed(() => {
  if (tab.value === "cloud") return "红方  评分";
  return masterListOpen.value ? "对局列表" : "红胜 / 和 / 黑胜";
});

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

async function playHit(hit: BookHit) {
  if (game.gameOver) return;
  if (game.enginePlays(game.turn)) return;
  await game.playEngineMove(hit.mv);
}

async function playMasterHit(hit: MasterHit) {
  if (game.gameOver || game.replayMode) return;
  if (game.enginePlays(game.turn)) return;
  await game.playEngineMove(hit.mv);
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
      <span class="cols">{{ colsText }}</span>
    </header>

    <div
      ref="listEl"
      class="book-hits"
      :class="{ scrolling }"
      @scroll="onScroll"
    >
      <template v-if="tab === 'cloud'">
        <article
          v-for="(hit, i) in book.hits"
          :key="`${hit.mv}-${i}`"
          class="hit"
          :title="hit.note ? `${hit.note}\n${hit.source}` : hit.source"
          @dblclick="playHit(hit)"
        >
          <span class="hit-no">{{ i + 1 }}.</span>
          <span class="hit-move">{{ hit.cn }}</span>
          <span class="hit-score">{{ hit.score }}</span>
        </article>
        <p v-if="book.error" class="panel-error">{{ book.error }}</p>
        <p v-else-if="!book.hits.length" class="panel-hint">{{ emptyText }}</p>
      </template>

      <template v-else-if="masterListOpen">
        <button class="master-back" type="button" @click="closeMasterList">
          ‹ 返回着法
        </button>
        <p class="master-list-title">
          {{ masterListName ? `${masterListName} · ` : "" }}对局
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
            <span class="master-hit-name">{{ hit.cn }}</span>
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
  min-height: 140px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid #3a3d43;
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
  background: #1e1f22;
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
  background: #2b2d31;
  color: #5b8cff;
}

.cols {
  font-size: 12px;
  color: var(--fg-dim);
  white-space: nowrap;
}

.book-hits {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-right: 2px;
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}

.book-hits:hover,
.book-hits.scrolling {
  scrollbar-color: #5a5d63 transparent;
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
  background: #5a5d63;
}

.hit {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 10px;
  background: #1e1f22;
  cursor: pointer;
}

.hit:hover {
  background: #232427;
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
  color: #5b8cff;
  font-size: 15px;
}

.hit-score {
  flex: none;
  min-width: 46px;
  padding: 4px 12px;
  border-radius: 12px;
  background: #2c3860;
  color: #6d9bff;
  font-size: 13px;
  font-weight: 600;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.master-hit {
  padding: 7px 10px 6px;
  border-radius: 8px;
  cursor: pointer;
}

.master-hit:hover {
  background: #232427;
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
  color: #e7e8ea;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.master-hit-count {
  flex: none;
  color: #5b8cff;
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
  color: #e34234;
  font-weight: 600;
}

.result-draw {
  color: #8a8e96;
}

.result-black {
  color: #e7e8ea;
  font-weight: 600;
}

.master-hit-bar {
  display: flex;
  gap: 1px;
  height: 4px;
  border-radius: 2px;
  overflow: hidden;
  background: #2b2d31;
}

.master-hit-bar i {
  min-width: 0;
  flex-basis: 0;
}

.bar-red {
  background: #e34234;
}

.bar-draw {
  background: #8a8e96;
  opacity: 0.7;
}

.bar-black {
  background: #c8cbd1;
}

.all-games,
.master-back {
  align-self: flex-start;
  border: none;
  background: none;
  color: #5b8cff;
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
  border-bottom: 1px solid #33363b;
}

.master-game-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.master-game-players {
  min-width: 0;
  color: #e7e8ea;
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
  color: #e34234;
}

.master-game-result.is-black {
  color: #e7e8ea;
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
  border: 1px solid #3a3d43;
  border-radius: 6px;
  background: #1e1f22;
  color: #e7e8ea;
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
  color: #e0a33a;
}
</style>
