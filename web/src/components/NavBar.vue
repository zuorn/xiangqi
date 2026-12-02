<script setup lang="ts">
import { onBeforeUnmount } from "vue";
import { useNavStore } from "../stores/nav";

const nav = useNavStore();

let holdTimer: number | null = null;
let holdRepeat: number | null = null;
let holdFired = false;

function holdStart(action: () => void) {
  holdFired = false;
  holdTimer = window.setTimeout(() => {
    holdFired = true;
    action();
    holdRepeat = window.setInterval(action, 180);
  }, 350);
}

function holdEnd() {
  if (holdTimer != null) window.clearTimeout(holdTimer);
  if (holdRepeat != null) window.clearInterval(holdRepeat);
  holdTimer = null;
  holdRepeat = null;
}

function clickOrHold(action: () => void) {
  if (holdFired) {
    holdFired = false;
    return;
  }
  action();
}

onBeforeUnmount(() => {
  nav.stopPlay();
  holdEnd();
});
</script>

<template>
  <div class="nav-bar">
    <div class="nav-buttons">
      <button
        class="nav-btn nav-btn--start"
        type="button"
        title="回到开始"
        :disabled="nav.atStart"
        @click="clickOrHold(nav.first)"
      >
        <svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
          <path d="M200.49,199.51a12,12,0,0,1-17,17l-80-80a12,12,0,0,1,0-17l80-80a12,12,0,0,1,17,17L129,128ZM72,36A12,12,0,0,0,60,48V208a12,12,0,0,0,24,0V48A12,12,0,0,0,72,36Z" />
        </svg>
      </button>
      <button
        class="nav-btn nav-btn--prev"
        type="button"
        title="上一步（长按连续）"
        :disabled="nav.atStart"
        @pointerdown="holdStart(nav.prev)"
        @pointerup="holdEnd"
        @pointerleave="holdEnd"
        @click="clickOrHold(nav.prev)"
      >
        <svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
          <path d="M168.49,199.51a12,12,0,0,1-17,17l-80-80a12,12,0,0,1,0-17l80-80a12,12,0,0,1,17,17L97,128Z" />
        </svg>
      </button>
      <button
        class="nav-btn nav-btn--play"
        type="button"
        role="button"
        :title="`自动播放棋谱 · 右键改每步播放时间（当前 ${nav.interval}ms）`"
        aria-label="自动播放棋谱"
        :aria-pressed="nav.playing"
        :class="{ active: nav.playing }"
        :disabled="nav.total === 0"
        @click="nav.togglePlay"
        @contextmenu.prevent="nav.cycleSpeed"
      >
        <svg v-if="!nav.playing" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
          <path d="M240,128a15.74,15.74,0,0,1-7.6,13.51L88.32,229.65a16,16,0,0,1-16.2.3A15.86,15.86,0,0,1,64,216.13V39.87a15.86,15.86,0,0,1,8.12-13.82,16,16,0,0,1,16.2.3L232.4,114.49A15.74,15.74,0,0,1,240,128Z" />
        </svg>
        <svg v-else viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
          <path d="M208,32H184a8,8,0,0,0-8,8V216a8,8,0,0,0,8,8h24a8,8,0,0,0,8-8V40a8,8,0,0,0-8-8ZM80,32H56a8,8,0,0,0-8,8V216a8,8,0,0,0,8,8H80a8,8,0,0,0,8-8V40a8,8,0,0,0-8-8Z" />
        </svg>
      </button>
      <button
        class="nav-btn nav-btn--next"
        type="button"
        title="下一步（长按连续）"
        :disabled="nav.atEnd"
        @pointerdown="holdStart(nav.next)"
        @pointerup="holdEnd"
        @pointerleave="holdEnd"
        @click="clickOrHold(nav.next)"
      >
        <svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
          <path d="M184.49,136.49l-80,80a12,12,0,0,1-17-17L159,128,87.51,56.49a12,12,0,1,1,17-17l80,80A12,12,0,0,1,184.49,136.49Z" />
        </svg>
      </button>
      <button
        class="nav-btn nav-btn--end"
        type="button"
        title="跳到最后"
        :disabled="nav.atEnd"
        @click="clickOrHold(nav.last)"
      >
        <svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
          <path d="M152.49,119.51a12,12,0,0,1,0,17l-80,80a12,12,0,0,1-17-17L127,128,55.51,56.49a12,12,0,0,1,17-17ZM184,36a12,12,0,0,0-12,12V208a12,12,0,0,0,24,0V48a12,12,0,0,0-12-12Z" />
        </svg>
      </button>
    </div>
  </div>
</template>

<style scoped>
.nav-bar {
  /* 宽度由棋盘所在网格列决定（列宽 = 棋盘宽度），不再撑满整个 board-col */
  width: 100%;
  min-width: 0;
  height: 34px;
  flex: none;
  display: flex;
  align-items: center;
  margin-top: 0;
  padding: 0 8px;
  /* 顶边贴住棋盘/评估条，只保留下方圆角 */
  border-radius: 0 0 8px 8px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
}

.nav-buttons {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: space-evenly;
  gap: 6px;
}

.nav-btn {
  position: relative;
  width: 40px;
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--bg-elevated);
  color: var(--fg);
  cursor: pointer;
  transition: color 0.16s ease, background 0.16s ease, border-color 0.16s ease,
    box-shadow 0.16s ease;
}

.nav-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}

.nav-btn:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.nav-btn.active:not(:disabled) {
  border-color: rgba(var(--state-cyan-rgb), 0.55);
  background: linear-gradient(
    180deg,
    rgba(var(--state-cyan-rgb), 0.22),
    rgba(var(--state-cyan-rgb), 0.07)
  );
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.08),
    0 3px 10px rgba(var(--state-cyan-rgb), 0.14);
  color: var(--state-cyan-fg);
}

.nav-btn.active:not(:disabled)::after {
  content: "";
  position: absolute;
  bottom: 2px;
  left: 50%;
  width: 10px;
  height: 2px;
  border-radius: 2px;
  background: var(--state-cyan-fg);
  box-shadow: 0 0 6px rgba(var(--state-cyan-rgb), 0.6);
  transform: translateX(-50%);
}

.nav-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.nav-btn svg {
  width: 18px;
  height: 18px;
  fill: currentColor;
}
</style>
