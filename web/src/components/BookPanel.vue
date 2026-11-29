<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { open } from "@tauri-apps/plugin-dialog";
import { useBookStore } from "../stores/book";
import { useGameStore } from "../stores/game";
import type { BookHit, BookRule } from "../services/book";

const book = useBookStore();
const game = useGameStore();
const showSettings = ref(false);
const busy = ref(false);

const emptyText = computed(() => {
  if (!book.ready) return "加载中…";
  if (!book.settings.enabled) return "开局库已关闭";
  if (!book.settings.books.length) return "尚未添加本地开局库";
  if (offManual.value) return "已脱谱，不再查库";
  if (book.loading) return "查询中…";
  return "当前局面无库招";
});

const offManual = computed(
  () =>
    Math.floor(game.history.length / 2) >= book.settings.offManualSteps
);

onMounted(() => {
  void book.init();
});

watch(
  () =>
    [
      game.fen,
      game.history.length,
      book.ready,
      book.settings.enabled,
      book.settings.moveRule,
      book.settings.offManualSteps,
      book.settings.books.length
    ] as const,
  () => {
    void book.refresh(game.fen, game.history);
  },
  { immediate: true }
);

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

function onEnabled(e: Event) {
  void book.setEnabled((e.target as HTMLInputElement).checked);
}

async function addBook() {
  try {
    const path = await open({
      multiple: false,
      directory: false,
      title: "选择开局库",
      filters: [
        { name: "开局库", extensions: ["xqb", "obk", "pfBook", "pfbook"] }
      ]
    });
    if (typeof path === "string" && path) {
      busy.value = true;
      await book.add(path);
      busy.value = false;
    }
  } catch (e) {
    book.error = String(e);
  }
}

function onRule(e: Event) {
  void book.setMoveRule((e.target as HTMLSelectElement).value as BookRule);
}

function onOffManual(e: Event) {
  void book.setOffManual(Number((e.target as HTMLInputElement).value));
}

function onDelayStart(e: Event) {
  void book.setDelay(
    Number((e.target as HTMLInputElement).value),
    book.settings.delayEnd
  );
}

function onDelayEnd(e: Event) {
  void book.setDelay(
    book.settings.delayStart,
    Number((e.target as HTMLInputElement).value)
  );
}

async function removeBook(path: string) {
  await book.remove(path);
}

async function playHit(hit: BookHit) {
  if (game.gameOver) return;
  if (game.enginePlays(game.turn)) return;
  await game.playEngineMove(hit.mv);
}
</script>

<template>
  <section class="book-panel">
    <header class="panel-head">
      <h2 class="panel-title">开局库</h2>
      <button class="mini" type="button" @click="showSettings = true">
        设置
      </button>
      <label class="book-toggle">
        <input
          type="checkbox"
          :checked="book.settings.enabled"
          @change="onEnabled"
        />
        启用
      </label>
    </header>

    <div class="book-hits">
      <article
        v-for="(hit, i) in book.hits"
        :key="`${hit.mv}-${hit.source}-${i}`"
        class="hit"
        :title="hit.note ? `${hit.note}\n${hit.source}` : hit.source"
        @dblclick="playHit(hit)"
      >
        <div class="hit-head">
          <span class="hit-move">{{ hit.cn }}</span>
          <span class="hit-score">{{ hit.score }}</span>
          <span class="hit-rate">{{ hit.winRate.toFixed(2) }}%</span>
          <span class="hit-stats">{{ hit.win }}/{{ hit.draw }}/{{ hit.lost }}</span>
        </div>
        <div class="hit-source">{{ hit.source }}</div>
      </article>
      <p v-if="book.error" class="panel-error">{{ book.error }}</p>
      <p v-else-if="!book.hits.length" class="panel-hint">{{ emptyText }}</p>
    </div>

    <div v-if="showSettings" class="modal-mask" @click.self="showSettings = false">
      <div class="modal-card">
        <header class="modal-head">
          <h3 class="modal-title">开局库设置</h3>
          <button class="mini" type="button" @click="showSettings = false">关闭</button>
        </header>
        <div class="book-settings">
          <div class="book-list">
            <div v-for="p in book.settings.books" :key="p" class="book-item">
              <span class="book-name" :title="p">{{ fileName(p) }}</span>
              <button class="mini" type="button" @click="removeBook(p)">
                移除
              </button>
            </div>
            <p v-if="!book.settings.books.length" class="panel-hint">尚未添加本地库</p>
          </div>
          <button class="mini add" type="button" :disabled="busy" @click="addBook">
            添加开局库…
          </button>
          <div class="setting-row">
            <label class="setting">
              选招
              <select :value="book.settings.moveRule" @change="onRule">
                <option value="BEST_SCORE">最佳分数</option>
                <option value="BEST_WINRATE">最佳胜率</option>
                <option value="POSITIVE_RANDOM">正分随机</option>
                <option value="FULL_RANDOM">全随机</option>
              </select>
            </label>
            <label class="setting">
              脱谱步数
              <input
                type="number"
                min="0"
                max="9999"
                :value="book.settings.offManualSteps"
                @change="onOffManual"
              />
            </label>
          </div>
          <div class="setting-row">
            <label class="setting">
              延迟(ms)
              <input
                type="number"
                min="0"
                max="600000"
                :value="book.settings.delayStart"
                @change="onDelayStart"
              />
              <span>~</span>
              <input
                type="number"
                min="0"
                max="600000"
                :value="book.settings.delayEnd"
                @change="onDelayEnd"
              />
            </label>
          </div>
          <p class="panel-hint">双击库招可直接走子；引擎对弈时自动取首条。</p>
        </div>
      </div>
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

.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.55);
}

.modal-card {
  width: 340px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border-radius: 10px;
  background: var(--bg-panel);
  border: 1px solid #3a3d43;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.5);
}

.modal-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.modal-head .mini {
  margin-left: auto;
}

.modal-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 1px;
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

.mini {
  padding: 3px 8px;
  border: 1px solid #3a3d43;
  border-radius: 6px;
  background: #232427;
  color: var(--fg);
  font-size: 12px;
  cursor: pointer;
}

.mini:disabled {
  opacity: 0.45;
  cursor: default;
}

.book-toggle {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--fg-dim);
  cursor: pointer;
}

.book-toggle input {
  accent-color: var(--accent);
}

.book-settings {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.book-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.book-item {
  display: flex;
  align-items: center;
  gap: 6px;
}

.book-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}

.add {
  align-self: flex-start;
}

.setting-row {
  display: flex;
  gap: 10px;
  align-items: center;
}

.setting {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--fg-dim);
}

.setting select,
.setting input {
  padding: 2px 4px;
  border-radius: 5px;
  border: 1px solid #3a3d43;
  background: #1e1f22;
  color: var(--fg);
  font-size: 12px;
}

.setting input {
  width: 58px;
}

.book-hits {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-right: 2px;
}

.hit {
  padding: 5px 8px;
  border-radius: 6px;
  background: #232427;
  border-left: 3px solid #3a3d43;
  cursor: pointer;
}

.hit:hover {
  border-left-color: var(--accent);
}

.hit-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.hit-move {
  font-size: 13px;
  font-weight: 600;
}

.hit-score {
  margin-left: auto;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.hit-rate {
  font-size: 12px;
  color: var(--fg-dim);
  font-variant-numeric: tabular-nums;
}

.hit-stats {
  font-size: 11px;
  color: var(--fg-dim);
  font-variant-numeric: tabular-nums;
}

.hit-source {
  margin-top: 2px;
  font-size: 11px;
  color: var(--fg-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
