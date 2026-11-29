<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { open, save } from "@tauri-apps/plugin-dialog";
import { useGameStore } from "../stores/game";
import { useManualStore } from "../stores/manual";

const manual = useManualStore();
const game = useGameStore();
const listEl = ref<HTMLElement | null>(null);

const recordState = computed(() => {
  if (!game.history.length) return "尚无着法";
  return game.dirty ? "未保存" : "已保存";
});

watch(
  () => game.history.length,
  () => {
    manual.notice = "";
  }
);

watch(
  () => manual.cursor,
  () => {
    void nextTick(() => {
      listEl.value
        ?.querySelector<HTMLElement>(".move-row.current")
        ?.scrollIntoView({ block: "nearest" });
    });
  }
);

async function openFile() {
  try {
    const path = await open({
      multiple: false,
      directory: false,
      title: "打开棋谱",
      filters: [{ name: "PGN 棋谱", extensions: ["pgn"] }]
    });
    if (typeof path === "string" && path) {
      await manual.openFile(path);
    }
  } catch (e) {
    manual.error = String(e);
  }
}

function stepNo(id: number): string {
  return id % 2 === 1 ? `${(id + 1) / 2}.` : "";
}

async function saveGame(asNew: boolean) {
  try {
    const path =
      !asNew && game.savedPath
        ? game.savedPath
        : await save({
            title: "保存棋谱",
            defaultPath: "对局.pgn",
            filters: [{ name: "PGN 棋谱", extensions: ["pgn"] }]
          });
    if (typeof path === "string" && path) {
      const target = /\.pgn$/i.test(path) ? path : `${path}.pgn`;
      await manual.saveTo(target);
    }
  } catch (e) {
    manual.error = String(e);
  }
}
</script>

<template>
  <section class="manual-panel" :class="{ expanded: manual.open }">
    <header class="panel-head">
      <h2 class="panel-title">棋谱</h2>
      <span v-if="manual.open" class="file-name" :title="manual.path">
        {{ manual.fileName }}
      </span>
      <button
        class="mini"
        type="button"
        :disabled="manual.loading"
        @click="openFile"
      >
        {{ manual.loading ? "打开中…" : "打开…" }}
      </button>
      <button v-if="manual.open" class="mini" type="button" @click="manual.close()">
        关闭
      </button>
    </header>

    <template v-if="manual.open">
      <p v-if="manual.name || manual.metaLine" class="manual-meta">
        {{ manual.name }}<span v-if="manual.name && manual.metaLine"> · </span>{{ manual.metaLine }}
      </p>
      <div class="controls">
        <button
          class="mini"
          type="button"
          :disabled="manual.cursor <= -1"
          @click="manual.first()"
        >
          首
        </button>
        <button
          class="mini"
          type="button"
          :disabled="manual.cursor <= -1"
          @click="manual.prev()"
        >
          上
        </button>
        <button
          class="mini"
          type="button"
          :disabled="manual.cursor >= manual.nodes.length - 1"
          @click="manual.next()"
        >
          下
        </button>
        <button
          class="mini"
          type="button"
          :disabled="manual.cursor >= manual.nodes.length - 1"
          @click="manual.last()"
        >
          末
        </button>
        <span class="step-count">
          {{ manual.cursor + 1 }}/{{ manual.nodes.length }}
        </span>
      </div>
      <div ref="listEl" class="move-list">
        <button
          class="move-row"
          :class="{ current: manual.cursor === -1 }"
          type="button"
          @click="manual.jump(-1)"
        >
          <span class="move-no"></span>
          <span class="move-cn">开始局面</span>
        </button>
        <button
          v-for="(node, i) in manual.nodes"
          :key="node.id"
          class="move-row"
          :class="{ current: manual.cursor === i }"
          type="button"
          @click="manual.jump(i)"
        >
          <span class="move-no">{{ stepNo(node.id) }}</span>
          <span class="move-cn">{{ node.cn || node.mv }}</span>
          <span v-if="node.remark" class="move-remark">{{ node.remark }}</span>
        </button>
      </div>
      <p v-if="manual.error" class="panel-error">{{ manual.error }}</p>
      <p v-else class="panel-hint">点击着法或使用按钮回放；回放为只读浏览。</p>
    </template>
    <template v-else>
      <div class="record-row">
        <span class="record-label">当前对局</span>
        <span class="record-count">{{ game.history.length }} 步</span>
        <span class="record-state" :class="{ dirty: game.dirty }">
          {{ recordState }}
        </span>
        <button
          class="mini"
          type="button"
          :disabled="!game.history.length || manual.saving"
          @click="saveGame(false)"
        >
          保存
        </button>
        <button
          class="mini"
          type="button"
          :disabled="!game.history.length || manual.saving"
          @click="saveGame(true)"
        >
          另存为
        </button>
      </div>
      <p v-if="manual.error" class="panel-error">{{ manual.error }}</p>
      <p v-else-if="manual.notice" class="panel-hint">{{ manual.notice }}</p>
    </template>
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
  margin-right: auto;
  padding: 1px 7px;
  border-radius: 999px;
  background: #2b2d31;
  color: var(--fg-dim);
  font-size: 11px;
}

.record-state.dirty {
  color: #e0a33a;
}

.controls {
  display: flex;
  align-items: center;
  gap: 6px;
}

.step-count {
  margin-left: auto;
  font-size: 12px;
  color: var(--fg-dim);
  font-variant-numeric: tabular-nums;
}

.move-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding-right: 2px;
}

.move-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  flex: none;
  padding: 3px 8px;
  border: none;
  border-left: 3px solid transparent;
  border-radius: 5px;
  background: #232427;
  color: var(--fg);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.move-row:hover {
  border-left-color: #55585e;
}

.move-row.current {
  border-left-color: var(--accent);
  background: #2b2d31;
}

.move-no {
  width: 26px;
  flex: none;
  color: var(--fg-dim);
  font-variant-numeric: tabular-nums;
}

.move-cn {
  flex: none;
}

.move-remark {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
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
