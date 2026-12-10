<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { MoveClass } from "../services/review";
import { useLinkStore } from "../stores/link";

/**
 * 辅助走子的拦截弹窗：坏着不自动同步，问一句「同步还是悔棋」。
 * 弹窗期间棋盘是锁着的（link.assistPhase !== "idle"），所以这里必须给个明确答复。
 */

const link = useLinkStore();

const pending = computed(() => link.assistPending);
const open = computed(() => link.assistPhase === "prompting" && !!link.assistPending);

const GRADE: Record<MoveClass, string> = {
  best: "最佳",
  excellent: "优秀",
  good: "好着",
  inaccuracy: "软着",
  mistake: "错着",
  blunder: "漏着",
  missedWin: "错失良机"
};

const gradeName = computed(() =>
  pending.value?.cls ? GRADE[pending.value.cls] : "没有评分"
);

const lossText = computed(() =>
  pending.value?.loss != null ? pending.value.loss.toFixed(1) : ""
);

const undoBtn = ref<HTMLButtonElement | null>(null);

function undo() {
  void link.abortAssist();
}

function confirm() {
  void link.approveAssist();
}

function onKeydown(e: KeyboardEvent) {
  if (!open.value) return;
  if (e.key === "Escape") {
    e.preventDefault();
    undo();
  }
}

onMounted(() => {
  window.addEventListener("keydown", onKeydown);
});

// 弹窗每次都重新挂载，打开时把焦点放到「悔棋」上：回车即悔棋，避免手一抖把坏棋按出去
watch(open, (v) => {
  if (!v) return;
  void nextTick(() => undoBtn.value?.focus());
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <div v-if="open" class="assist-mask">
    <div class="assist-card" role="dialog" aria-modal="true" aria-label="走子评分">
      <header class="assist-head">
        <span class="assist-chip" :class="`is-${pending?.tone ?? 'warn'}`">
          {{ pending?.text || "…" }}
        </span>
        <div class="assist-title">
          <strong>{{ gradeName }}</strong>
          <span v-if="pending?.loss != null">损失 {{ lossText }} 个胜率点</span>
          <span v-else>这一手没算出评分</span>
        </div>
      </header>

      <div class="assist-body">
        <p class="assist-line">
          你走的是 <b>{{ pending?.cn || pending?.mv }}</b>
        </p>
        <p v-if="pending?.suggestCn || pending?.bestMv" class="assist-line">
          引擎首选是 <b>{{ pending?.suggestCn || pending?.bestMv }}</b>
        </p>
        <p class="assist-hint">
          这一手还没发到实战。确认同步才会点过去；悔棋撤掉重走，不影响实战盘面。
        </p>
      </div>

      <footer class="assist-actions">
        <button ref="undoBtn" class="assist-btn primary" type="button" @click="undo">
          悔棋
        </button>
        <button class="assist-btn" type="button" @click="confirm">确认同步</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.assist-mask {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--overlay);
}

.assist-card {
  width: 400px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px;
  border-radius: 12px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  box-shadow: var(--modal-shadow);
}

.assist-head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.assist-chip {
  flex: none;
  width: 42px;
  height: 42px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  font-size: 16px;
  font-weight: 700;
  line-height: 1;
  color: #fff;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
}

.assist-chip.is-good {
  background: #2f8f4e;
}

.assist-chip.is-warn {
  background: #c98a1a;
}

.assist-chip.is-bad {
  background: #c0392b;
}

.assist-chip.is-book {
  background: #2f6f9f;
}

.assist-title {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.assist-title strong {
  font-size: 16px;
  letter-spacing: 1px;
}

.assist-title span {
  font-size: 12px;
  color: var(--fg-dim);
}

.assist-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg-sunken);
}

.assist-line {
  margin: 0;
  font-size: 13px;
  color: var(--fg);
}

.assist-line b {
  font-weight: 600;
}

.assist-hint {
  margin: 2px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--fg-dim);
}

.assist-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

.assist-btn {
  min-width: 96px;
  padding: 7px 14px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg-elevated);
  color: var(--fg);
  font-size: 13px;
  cursor: pointer;
}

.assist-btn:hover {
  border-color: var(--accent);
}

.assist-btn.primary {
  border-color: var(--accent);
  background: rgba(200, 64, 47, 0.22);
  font-weight: 600;
}

.assist-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
</style>