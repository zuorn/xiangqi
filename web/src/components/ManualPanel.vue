<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useGameStore } from "../stores/game";
import { useManualStore } from "../stores/manual";

interface MoveCell {
  text: string;
  remark: string | null;
  index: number | null;
  current: boolean;
}

interface MoveRow {
  no: number;
  red: MoveCell | null;
  black: MoveCell | null;
}

const manual = useManualStore();
const game = useGameStore();
const listEl = ref<HTMLElement | null>(null);

const recordState = computed(() => {
  if (!game.history.length) return "尚无着法";
  return game.dirty ? "未保存" : "已保存";
});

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
      current: k === currentIndex
    };
  };
  const rows: MoveRow[] = [];
  for (let i = 0; i < items.length; i += 2) {
    rows.push({ no: i / 2 + 1, red: cell(i), black: cell(i + 1) });
  }
  return rows;
}

const rows = computed<MoveRow[]>(() =>
  manual.open
    ? toRows(
        manual.nodes.map((n) => ({ text: n.cn || n.mv, remark: n.remark })),
        manual.cursor,
        true
      )
    : toRows(
        manual.record.map((cn) => ({ text: cn })),
        manual.record.length - 1,
        false
      )
);

const startCurrent = computed(() => manual.open && manual.cursor === -1);

function jumpTo(cell: MoveCell | null) {
  if (!cell || cell.index === null) return;
  void manual.jump(cell.index);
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

watch(() => manual.cursor, () => void nextTick(scrollCurrent));
watch(() => manual.record.length, () => void nextTick(scrollCurrent));
</script>

<template>
  <section class="manual-panel" :class="{ expanded: manual.open }">
    <header class="panel-head">
      <h2 class="panel-title">棋谱</h2>
      <span v-if="manual.open" class="file-name" :title="manual.path">
        {{ manual.fileName }}
      </span>
      <button v-if="manual.open" class="mini" type="button" @click="manual.close()">
        关闭
      </button>
    </header>

    <template v-if="manual.open">
      <p v-if="manual.name || manual.metaLine" class="manual-meta">
        {{ manual.name }}<span v-if="manual.name && manual.metaLine"> · </span>{{ manual.metaLine }}
      </p>
    </template>
    <div v-else class="record-row">
      <span class="record-label">当前对局</span>
      <span class="record-count">{{ game.history.length }} 步</span>
      <span class="record-state" :class="{ dirty: game.dirty }">
        {{ recordState }}
      </span>
    </div>

    <div ref="listEl" class="move-list">
      <button
        class="start-row"
        :class="{ current: startCurrent, jumpable: manual.open }"
        type="button"
        @click="manual.jump(-1)"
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
          :class="{ current: row.red.current, jumpable: manual.open }"
          type="button"
          @click="jumpTo(row.red)"
        >
          <span class="move-text">{{ row.red.text }}</span>
          <span v-if="row.red.remark" class="move-remark">{{ row.red.remark }}</span>
        </button>
        <span v-else class="move-cell"></span>
        <button
          v-if="row.black"
          class="move-cell"
          :class="{ current: row.black.current, jumpable: manual.open }"
          type="button"
          @click="jumpTo(row.black)"
        >
          <span class="move-text">{{ row.black.text }}</span>
          <span v-if="row.black.remark" class="move-remark">{{ row.black.remark }}</span>
        </button>
        <span v-else class="move-cell"></span>
      </div>
    </div>

    <p v-if="manual.error" class="panel-error">{{ manual.error }}</p>
    <p v-else-if="manual.open" class="panel-hint">点击着法或用棋盘下方按钮回放；回放为只读浏览。</p>
    <p v-else-if="manual.notice" class="panel-hint">{{ manual.notice }}</p>
  </section>
</template>

<style scoped>
.manual-panel {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid #3a3d43;
}

.manual-panel.expanded {
  height: 300px;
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

.manual-meta {
  margin: 0;
  font-size: 12px;
  color: var(--fg-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.record-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.record-label {
  color: var(--fg-dim);
}

.record-count {
  color: var(--fg-dim);
  font-variant-numeric: tabular-nums;
}

.record-state {
  padding: 1px 7px;
  border-radius: 999px;
  background: #232427;
  color: var(--fg-dim);
  font-size: 11px;
}

.record-state.dirty {
  color: #e0a33a;
}

.move-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-right: 2px;
}

.manual-panel:not(.expanded) .move-list {
  max-height: 168px;
}

.start-row {
  display: flex;
  align-items: center;
  gap: 8px;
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
  background: #3a3d43;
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
  background: #232427;
}

.move-cell.current {
  border-color: var(--accent);
  background: #34373c;
}

.move-cell.red .move-text {
  color: #e0604a;
}

.move-text {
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
  color: #e0a33a;
}
</style>
