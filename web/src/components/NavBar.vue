<script setup lang="ts">
import { computed } from "vue";
import { useGameStore } from "../stores/game";
import { useManualStore } from "../stores/manual";

const manual = useManualStore();
const game = useGameStore();

const label = computed(() => {
  if (!manual.open) return `当前对局 · 共 ${game.history.length} 步`;
  if (manual.cursor < 0) return `开始 · 共 ${manual.nodes.length} 步`;
  return `第 ${manual.cursor + 1} / ${manual.nodes.length} 步`;
});

const atStart = computed(() => !manual.open || manual.cursor <= -1);
const atEnd = computed(
  () => !manual.open || manual.cursor >= manual.nodes.length - 1
);
</script>

<template>
  <div class="nav-bar">
    <span class="nav-label">{{ label }}</span>
    <div class="nav-buttons">
      <button
        class="nav-btn"
        type="button"
        title="回到开始"
        :disabled="atStart"
        @click="manual.first()"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 5v14" />
          <path d="M18 5l-8 7 8 7z" />
        </svg>
      </button>
      <button
        class="nav-btn"
        type="button"
        title="上一步"
        :disabled="atStart"
        @click="manual.prev()"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M15 5l-8 7 8 7z" />
        </svg>
      </button>
      <button
        class="nav-btn"
        type="button"
        title="下一步"
        :disabled="atEnd"
        @click="manual.next()"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 5l8 7-8 7z" />
        </svg>
      </button>
      <button
        class="nav-btn"
        type="button"
        title="跳到最后"
        :disabled="atEnd"
        @click="manual.last()"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M18 5v14" />
          <path d="M6 5l8 7-8 7z" />
        </svg>
      </button>
    </div>
  </div>
</template>

<style scoped>
.nav-bar {
  width: 100%;
  height: 34px;
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 10px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid #3a3d43;
}

.nav-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--fg-dim);
  font-variant-numeric: tabular-nums;
}

.nav-buttons {
  margin-left: auto;
  display: flex;
  gap: 4px;
}

.nav-btn {
  width: 26px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid #3a3d43;
  border-radius: 5px;
  background: #232427;
  color: var(--fg);
  cursor: pointer;
}

.nav-btn:hover:not(:disabled) {
  border-color: var(--accent);
}

.nav-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.nav-btn svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
</style>
