<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../services/ipc";
import { isSoundEnabled, setSoundEnabled } from "../services/sound";
import { useEngineStore } from "../stores/engine";
import { useGameStore } from "../stores/game";
import { useLinkStore } from "../stores/link";
import { useManualStore } from "../stores/manual";
import { useThemeStore } from "../stores/theme";
import { useViewStore } from "../stores/view";

/** 源码仓库地址，顶部栏 GitHub 按钮打开这里 */
const GITHUB_URL = "https://github.com/zuorn/xiangqi";

const emit = defineEmits<{
  (e: "open-settings"): void;
  (e: "open-save", anchor?: DOMRect): void;
  (e: "open-import", anchor?: DOMRect): void;
}>();

const game = useGameStore();
const engine = useEngineStore();
const link = useLinkStore();
const manual = useManualStore();
const theme = useThemeStore();
const view = useViewStore();
const soundOn = ref(isSoundEnabled());
const toolbarRef = ref<HTMLElement | null>(null);
const saveBtnRef = ref<HTMLButtonElement | null>(null);
const importBtnRef = ref<HTMLButtonElement | null>(null);
const compact = ref(false);
let toolbarObserver: ResizeObserver | null = null;

function openSavePanel() {
  const rect = saveBtnRef.value?.getBoundingClientRect();
  emit("open-save", rect ?? undefined);
}

function openImportPanel() {
  const rect = importBtnRef.value?.getBoundingClientRect();
  emit("open-import", rect ?? undefined);
}

// 以「完整文字」状态逐个测量按钮实际宽度：放不下则切换到纯图标模式
function measureToolbar() {
  const el = toolbarRef.value;
  if (!el) return;
  el.classList.add("measuring");
  const style = getComputedStyle(el);
  const gap = Number.parseFloat(style.columnGap) || 0;
  const items = Array.from(el.children) as HTMLElement[];
  const needed = items.reduce(
    (sum, child) => sum + child.getBoundingClientRect().width,
    0
  ) + gap * Math.max(0, items.length - 1);
  const available =
    el.clientWidth -
    (Number.parseFloat(style.paddingLeft) || 0) -
    (Number.parseFloat(style.paddingRight) || 0);
  el.classList.remove("measuring");
  compact.value = needed > available + 1;
}

function scheduleMeasure() {
  requestAnimationFrame(measureToolbar);
}

onMounted(() => {
  window.addEventListener("resize", scheduleMeasure);
  if (toolbarRef.value) {
    toolbarObserver = new ResizeObserver(scheduleMeasure);
    toolbarObserver.observe(toolbarRef.value);
  }
  scheduleMeasure();
});
onBeforeUnmount(() => {
  window.removeEventListener("resize", scheduleMeasure);
  toolbarObserver?.disconnect();
});

function toggleSound() {
  soundOn.value = !soundOn.value;
  setSoundEnabled(soundOn.value);
}

/** 打开源码仓库：桌面端走 Rust 的 open_external（默认浏览器），浏览器预览时直接开新页 */
async function openGithub() {
  try {
    if (inTauri()) {
      await invoke("open_external", { url: GITHUB_URL });
    } else {
      window.open(GITHUB_URL, "_blank", "noopener");
    }
  } catch {
    /* 打不开浏览器不影响棋局 */
  }
}

const linkModeLabel = computed(() =>
  link.mode === "watch" ? "观战分析" : "自动走子"
);

function toggleLinkMode() {
  link.setMode(link.mode === "watch" ? "auto" : "watch");
}

const canSave = computed(
  () => game.history.length > 0 && !manual.open && !manual.saving
);
const sideDisabled = computed(
  () => !game.ready || !engine.selected || manual.open || link.running
);
const canPlayNow = computed(
  () =>
    game.ready &&
    !game.gameOver &&
    !game.replayMode &&
    !manual.open &&
    !link.running
);

async function stopLink() {
  if (link.running) {
    await link.stop();
  }
}

async function restart() {
  await stopLink();
  manual.close();
  await game.restart();
}

async function toggleAnalyze() {
  if (engine.analyzing) {
    await engine.stop();
    return;
  }
  await engine.start(game.fen, game.history, {
    ply: game.history.length,
    redToMove: game.redGo
  });
}

async function playNow() {
  if (!canPlayNow.value) return;
  // 启动引擎只走一步；思考中再次点击则立即取当前最佳着法
  await game.playOneMove();
}

/** 换着：引擎思考中可换候选；引擎刚走完一步可收回重走 */
const canSwap = computed(() => {
  if (
    !game.ready ||
    game.gameOver ||
    game.replayMode ||
    manual.open ||
    link.running ||
    !engine.selected
  ) {
    return false;
  }
  const last = game.lastEngineMove;
  const lastMatches =
    !!last &&
    game.history.length > 0 &&
    game.history[game.history.length - 1] === last;
  const pendingOneShot = game.oneShotSide === game.turn;
  return engine.awaitingMove || (lastMatches && !pendingOneShot);
});

function swapMove() {
  if (!canSwap.value) return;
  void game.swapMove();
}
</script>

<template>
  <div
    ref="toolbarRef"
    class="tool-buttons-container tool-buttons-container--labels"
    :class="{ compact }"
  >
    <button
      class="tool-btn-outer"
      type="button"
      title="新建棋谱"
      @click="restart"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4.5 3h10l5 5v13H4.5z" />
        <path d="M14.5 3v5h5" />
        <path d="M12 11v7M8.75 14.5h6.5" />
      </svg>
      <span class="tool-btn-label">新局</span>
    </button>

    <button
      ref="importBtnRef"
      class="tool-btn-outer"
      type="button"
      title="导入棋谱"
      @click="openImportPanel"
    >
      <svg class="tool-btn-icon tool-btn-icon--import" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="5" y="4" width="14" height="16" rx="1.5" />
        <path d="M9 4V3.2a3 3 0 0 1 6 0V4" />
        <rect x="8" y="4" width="8" height="3.5" rx="0.6" />
        <path d="M8.5 12h7M8.5 16h7" />
      </svg>
      <span class="tool-btn-label">导入</span>
    </button>

    <div class="tool-save-group" @click.stop>
      <button
        ref="saveBtnRef"
        class="tool-btn-outer"
        type="button"
        title="保存 / 分享"
        :disabled="!canSave"
        @click="openSavePanel"
      >
        <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 3h11l3 3v15H5z" />
          <path d="M8 3v5h7V3" />
          <rect x="8" y="14" width="8" height="6" />
        </svg>
        <span class="tool-btn-label">保存</span>
      </button>
    </div>

    <span class="tool-btn-divider" aria-hidden="true">|</span>

    <button
      class="tool-btn-outer tool-btn-red"
      type="button"
      title="引擎执红"
      :class="{ active: game.engineRed }"
      :disabled="sideDisabled"
      @click="game.toggleEngineSide('red')"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="5" width="16" height="11" rx="1.5" />
        <path d="M12 16v3M8 19h8" />
      </svg>
      <span class="tool-btn-label">执红</span>
    </button>

    <button
      class="tool-btn-outer"
      type="button"
      title="引擎执黑"
      :class="{ active: game.engineBlack }"
      :disabled="sideDisabled"
      @click="game.toggleEngineSide('black')"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="5" width="16" height="11" rx="1.5" />
        <path d="M12 16v3M8 19h8" />
      </svg>
      <span class="tool-btn-label">执黑</span>
    </button>

    <span class="tool-btn-divider" aria-hidden="true">|</span>

    <button
      class="tool-btn-outer"
      type="button"
      title="局面分析"
      :class="{ active: engine.analyzing }"
      :disabled="!game.ready || game.autoPlaying || link.running"
      @click="toggleAnalyze"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="10.5" cy="10.5" r="5.5" />
        <path d="M14.5 14.5 20 20" />
      </svg>
      <span class="tool-btn-label">分析</span>
    </button>

    <button
      class="tool-btn-outer"
      type="button"
      title="立即出着（未开启引擎时自动让当前行棋方由引擎执子）"
      :disabled="!canPlayNow"
      @click="playNow"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M13 2 5 13h6l-1 9 9-12h-6z" />
      </svg>
      <span class="tool-btn-label">出着</span>
    </button>

    <button
      class="tool-btn-outer"
      type="button"
      title="换着（思考中排掉当前候选着法；刚走完则收回这一步换一着）"
      :disabled="!canSwap"
      @click="swapMove"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 8.5h13M17 8.5l-3-3M17 8.5l-3 3" />
        <path d="M20 15.5H7M7 15.5l3-3M7 15.5l3 3" />
      </svg>
      <span class="tool-btn-label">换着</span>
    </button>

    <span class="tool-btn-divider" aria-hidden="true">|</span>

    <button
      class="tool-btn-outer"
      type="button"
      title="翻转棋盘"
      :class="{ active: game.flipped }"
      :disabled="!game.ready"
      @click="game.toggleFlip()"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M8 3.5v17M8 20.5l-3-3M8 20.5l3-3" />
        <path d="M16 20.5V3.5M16 3.5l-3 3M16 3.5l3 3" />
      </svg>
      <span class="tool-btn-label">翻转</span>
    </button>

    <span class="tool-btn-divider" aria-hidden="true">|</span>

    <button
      class="tool-btn-outer"
      type="button"
      :class="{ 'mode-auto': link.mode === 'auto' }"
      :title="`连线模式：${linkModeLabel}（点击切换）`"
      @click="toggleLinkMode"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
      </svg>
      <span class="tool-btn-label">{{ linkModeLabel }}</span>
    </button>

    <button
      class="tool-btn-outer"
      type="button"
      :class="{ active: link.running }"
      :disabled="!game.ready || manual.open"
      :title="link.running ? '停止连线' : '连线目标窗口'"
      @click="link.toggle()"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="7" />
        <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
      </svg>
      <span class="tool-btn-label">{{ link.running ? "停止" : "连线" }}</span>
    </button>

    <span class="tool-btn-divider" aria-hidden="true">|</span>

    <button
      class="tool-btn-outer tool-icon-btn"
      type="button"
      :class="{ active: view.pure }"
      :title="
        view.pure
          ? '退出纯净模式（恢复侧栏面板与局势图）'
          : '纯净模式：只显示工具栏和棋盘，棋盘最大化'
      "
      aria-label="纯净模式"
      @click="view.togglePure()"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M9 3H3v6" />
        <path d="M15 3h6v6" />
        <path d="M21 15v6h-6" />
        <path d="M3 15v6h6" />
      </svg>
    </button>

    <button
      class="tool-btn-outer tool-icon-btn"
      type="button"
      :title="`主题：${theme.label}（点击切换 跟随系统 / 浅色 / 深色）`"
      aria-label="切换主题"
      @click="theme.cycle"
    >
      <svg
        v-if="theme.mode === 'light'"
        class="tool-btn-icon"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="4.2" />
        <path d="M12 2v2.4M12 19.6v2.4M2 12h2.4M19.6 12h2.4M4.9 4.9l1.7 1.7M17.4 17.4l1.7 1.7M19.1 4.9l-1.7 1.7M6.6 17.4l-1.7 1.7" />
      </svg>
      <svg
        v-else-if="theme.mode === 'dark'"
        class="tool-btn-icon"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path d="M20.2 14.3a8.2 8.2 0 1 1-10.5-10.5 6.6 6.6 0 0 0 10.5 10.5Z" />
      </svg>
      <svg v-else class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="4" width="18" height="13" rx="2" />
        <path d="M8 21h8M12 17v4" />
        <path d="M12 4v13" opacity="0.45" />
      </svg>
    </button>

    <button
      class="tool-btn-outer tool-icon-btn"
      type="button"
      :title="`音效开关（当前：${soundOn ? '开' : '关'}）`"
      aria-label="音效开关"
      @click="toggleSound"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 9v6h4l5 4V5L8 9z" />
        <path v-if="soundOn" d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" />
        <path v-else d="M17 9l4 6M21 9l-4 6" />
      </svg>
    </button>

    <button
      class="tool-btn-outer"
      type="button"
      title="设置（棋盘、引擎、连线、关于）"
      @click="emit('open-settings')"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
        <circle cx="16" cy="7" r="2" />
        <circle cx="8" cy="17" r="2" />
      </svg>
      <span class="tool-btn-label">设置</span>
    </button>

    <button
      class="tool-btn-outer tool-icon-btn"
      type="button"
      title="在 GitHub 上查看源码"
      aria-label="GitHub"
      @click="openGithub"
    >
      <svg
        class="tool-btn-icon tool-btn-icon--brand"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path
          d="M10.226 17.284c-2.965-.36-5.054-2.493-5.054-5.256 0-1.123.404-2.336 1.078-3.144-.292-.741-.247-2.314.09-2.965.898-.112 2.111.36 2.83 1.01.853-.269 1.752-.404 2.853-.404 1.1 0 1.999.135 2.807.382.696-.629 1.932-1.1 2.83-.988.315.606.36 2.179.067 2.942.72.854 1.101 2 1.101 3.167 0 2.763-2.089 4.852-5.098 5.234.763.494 1.28 1.572 1.28 2.807v2.336c0 .674.561 1.056 1.235.786 4.066-1.55 7.255-5.615 7.255-10.646C23.5 6.188 18.334 1 11.978 1 5.62 1 .5 6.188.5 12.545c0 4.986 3.167 9.12 7.435 10.669.606.225 1.19-.18 1.19-.786V20.63a2.9 2.9 0 0 1-1.078.224c-1.483 0-2.359-.808-2.987-2.313-.247-.607-.517-.966-1.034-1.033-.27-.023-.359-.135-.359-.27 0-.27.45-.471.898-.471.652 0 1.213.404 1.797 1.235.45.651.921.943 1.483.943.561 0 .92-.202 1.437-.719.382-.381.674-.718.944-.943"
        />
      </svg>
    </button>
  </div>
</template>

<style scoped>
.tool-buttons-container {
  width: 100%;
  /* 作为纵向 flex 项目，默认 min-width: auto 会被按钮撑成单行宽度，
     导致换行后第二行以被撑宽的容器为基准居中、跑出工具栏边框。
     这里允许收缩到父容器实际宽度，换行严格限制在工具栏内部。 */
  min-width: 0;
  max-width: 100%;
  min-height: 42px;
  display: flex;
  /* 窗口拖窄时按钮按行折返，避免工具栏把窗口撑住、出现横向裁切 */
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  column-gap: 7px;
  row-gap: 3px;
  padding: 3px 7px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
}

.tool-btn-outer {
  position: relative;
  display: inline-flex;
  flex: none;
  /* 允许在极窄空间内收缩，内容不向外溢出 */
  min-width: 0;
  max-width: 100%;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 6px;
  white-space: nowrap;
  overflow: hidden;
  border: 1px solid transparent;
  border-radius: 6px;
  background: none;
  color: var(--fg);
  font: inherit;
  cursor: pointer;
  transition: color 0.16s ease, background 0.16s ease, border-color 0.16s ease,
    box-shadow 0.16s ease, transform 0.16s ease;
}

.tool-btn-outer:not(:disabled):hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}

.tool-btn-outer:not(:disabled):active {
  transform: translateY(1px);
}

.tool-btn-outer:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.tool-btn-outer:disabled {
  opacity: 0.4;
  cursor: default;
}

.tool-btn-outer.tool-btn-red,
.tool-btn-outer.tool-btn-red:hover,
.tool-btn-outer.tool-btn-red:disabled {
  color: var(--danger);
}

/* 选中态：柔光渐变 + 内高光 + 底部指示线，按语义区分颜色 */
.tool-btn-outer.active,
.tool-btn-outer.mode-auto {
  --state-rgb: var(--state-blue-rgb);
  --state-fg: var(--state-blue-fg);
}

/* 连线「自动走子」用青色，和普通选中态区分 */
.tool-btn-outer.mode-auto {
  --state-rgb: var(--state-cyan-rgb);
  --state-fg: var(--state-cyan-fg);
}

.tool-btn-outer.tool-btn-red.active {
  --state-rgb: var(--state-red-rgb);
  --state-fg: var(--state-red-fg);
}

.tool-btn-outer.active:not(:disabled),
.tool-btn-outer.mode-auto:not(:disabled) {
  border-color: rgba(var(--state-rgb), 0.5);
  background: linear-gradient(
    180deg,
    rgba(var(--state-rgb), 0.22),
    rgba(var(--state-rgb), 0.07)
  );
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.08),
    inset 0 -1px 0 rgba(var(--state-rgb), 0.3),
    0 3px 10px rgba(var(--state-rgb), 0.12);
  color: var(--state-fg);
}

.tool-btn-outer.active:not(:disabled):hover,
.tool-btn-outer.mode-auto:not(:disabled):hover {
  background: linear-gradient(
    180deg,
    rgba(var(--state-rgb), 0.3),
    rgba(var(--state-rgb), 0.12)
  );
}

.tool-btn-outer.active:not(:disabled)::after,
.tool-btn-outer.mode-auto:not(:disabled)::after {
  content: "";
  position: absolute;
  bottom: 3px;
  left: 50%;
  width: 12px;
  height: 2px;
  border-radius: 2px;
  background: var(--state-fg);
  box-shadow: 0 0 6px rgba(var(--state-rgb), 0.6);
  transform: translateX(-50%);
}

.tool-btn-divider {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 30px;
  color: var(--scrollbar-thumb);
  font-size: 13px;
  user-select: none;
}

.tool-btn-icon {
  width: 17px;
  height: 17px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.tool-btn-icon--import {
  width: 19px;
  height: 19px;
  stroke-width: 1.85;
}

/* 品牌图标（GitHub）：官方标志本身是实心轮廓，改成填充并略收尺寸，
   避免实心块在 19px 的描边图标旁显得过重 */
.tool-btn-icon--brand {
  width: 16px;
  height: 16px;
  fill: currentColor;
  stroke: none;
}

.tool-btn-label {
  font-size: 13px;
  color: var(--fg-dim);
  white-space: nowrap;
}

.tool-btn-outer:hover .tool-btn-label {
  color: var(--fg);
}

.tool-btn-outer.tool-btn-red .tool-btn-label,
.tool-btn-outer.tool-btn-red:hover .tool-btn-label {
  color: var(--danger);
}

.tool-btn-outer.active:not(:disabled) .tool-btn-label,
.tool-btn-outer.mode-auto:not(:disabled) .tool-btn-label {
  color: var(--state-fg);
}

.tool-save-group {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
}

/* 纯图标小按钮（主题 / 音效 / GitHub），避免占满一整格宽度 */
.tool-icon-btn {
  width: 27px;
  min-width: 27px;
  padding: 0;
  gap: 0;
}

/* 宽度不足：只保留图标，仍用 title 显示名称 */
.tool-buttons-container.compact .tool-btn-outer {
  width: 32px;
  min-width: 32px;
  padding: 0;
  gap: 0;
}

.tool-buttons-container.compact .tool-btn-label {
  display: none;
}

.tool-buttons-container.compact .tool-btn-divider {
  width: 9px;
}

/* 测量时临时按完整文字布局，判断是否需要切换紧凑模式 */
.tool-buttons-container.measuring .tool-btn-outer {
  width: auto !important;
  min-width: 0 !important;
  padding: 0 6px !important;
  gap: 6px !important;
}

.tool-buttons-container.measuring .tool-btn-label {
  display: inline !important;
}

.tool-buttons-container.measuring .tool-btn-divider {
  width: 12px !important;
}
</style>
