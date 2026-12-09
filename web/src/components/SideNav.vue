<script setup lang="ts">
import { computed, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../services/ipc";
import { isSoundEnabled, setSoundEnabled } from "../services/sound";
import { useGameStore } from "../stores/game";
import { useLinkStore } from "../stores/link";
import { useManualStore } from "../stores/manual";
import { useNavStore } from "../stores/nav";
import { usePageStore, type PageId } from "../stores/page";
import { useThemeStore } from "../stores/theme";
import { useViewStore } from "../stores/view";

/** 源码仓库地址，侧栏底部 GitHub 按钮打开这里 */
const GITHUB_URL = "https://github.com/zuorn/xiangqi";

const emit = defineEmits<{
  (e: "navigate", id: PageId): void;
  (e: "open-settings"): void;
}>();

defineProps<{ settingsOpen?: boolean }>();

const page = usePageStore();
const theme = useThemeStore();
const game = useGameStore();
const link = useLinkStore();
const manual = useManualStore();
const nav = useNavStore();
const view = useViewStore();
const soundOn = ref(isSoundEnabled());

/** 顶部页面入口：后续新增页面只要在这里加一项，再在 App 里接上视图 */
const items: { id: PageId; label: string; hint: string }[] = [
  { id: "analysis", label: "分析", hint: "局面分析：棋盘、引擎与棋谱" },
  { id: "puzzle", label: "题库", hint: "杀法题库：每题唯一解的连将杀练习" }
];

/** 连线模式：自动走子 / 观战分析，和工具栏那个按钮同一套状态 */
const linkModeLabel = computed(() =>
  link.mode === "watch" ? "观战分析" : "自动走子"
);

function toggleLinkMode() {
  link.setMode(link.mode === "watch" ? "auto" : "watch");
}

const linkDisabled = computed(() => !game.ready || manual.open);

/** 只要棋盘不在最新局面（观战推演 / 回看历史着法推演），就给一个回实战的出口 */
const trialing = computed(() => link.deviated || nav.trialing);
/** 角标：观战推演显示实战已走的步数，本地回看推演显示当前停在第几手 */
const trialBadge = computed(() =>
  link.deviated ? link.pendingRealMoves : nav.cursor + 1
);
const trialHint = computed(() =>
  link.deviated
    ? `推演中 · 实战已走 ${link.pendingRealMoves} 步，点击或按 Esc 回到最新实战局面（连线不断）`
    : `推演中 · 当前停在第 ${nav.cursor + 1} 手，点击或按 Esc 回到最新实战局面`
);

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
</script>

<template>
  <nav class="side-nav" aria-label="主导航">
    <div class="nav-group">
      <button
        v-for="item in items"
        :key="item.id"
        class="nav-item"
        type="button"
        :class="{ active: page.current === item.id && !settingsOpen }"
        :title="item.hint"
        :aria-current="page.current === item.id ? 'page' : undefined"
        @click="emit('navigate', item.id)"
      >
        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <template v-if="item.id === 'analysis'">
            <circle cx="10.5" cy="10.5" r="5.5" />
            <path d="M14.5 14.5 20 20" />
          </template>
          <template v-else>
            <path d="M6 20V4" />
            <path d="M6 4h11l-2.6 3.6L17 11H6" />
          </template>
        </svg>
        <span class="nav-label">{{ item.label }}</span>
      </button>
    </div>

    <!-- 页面入口下面的操作入口：和工具栏的连线模式 / 连线 / 纯净模式共用同一份状态 -->
    <div class="nav-group nav-sub">
      <button
        class="nav-item"
        type="button"
        :class="{ 'mode-auto': link.mode === 'auto' }"
        :title="`连线模式：${linkModeLabel}（点击切换 自动走子 / 观战分析）`"
        @click="toggleLinkMode"
      >
        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
          <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
        </svg>
        <span class="nav-label">{{ link.mode === "watch" ? "观战" : "走子" }}</span>
      </button>

      <button
        class="nav-item"
        type="button"
        :class="{ active: link.running }"
        :disabled="linkDisabled"
        :title="link.running ? '停止连线' : '连线目标窗口'"
        @click="link.toggle()"
      >
        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="7" />
          <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
        </svg>
        <span class="nav-label">{{ link.running ? "停止" : "连线" }}</span>
      </button>

      <!-- 推演：本地棋盘已不在最新局面。点这里或按 Esc 回到最新局面，连线保持连接 -->
      <button
        v-if="trialing"
        class="nav-item deviating"
        type="button"
        :title="trialHint"
        @click="nav.exitTrial()"
      >
        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M4 12h12" />
          <path d="M12 7l5 5-5 5" />
          <path d="M5.5 5v14" opacity="0.55" />
        </svg>
        <span class="nav-label">回实战</span>
        <span class="nav-dot">{{ trialBadge }}</span>
      </button>

      <!-- 连线 / 回实战 与「纯净」之间加一条细分隔线：连线类操作和视图开关分开 -->
      <div class="nav-sep" aria-hidden="true"></div>

      <button
        class="nav-item"
        type="button"
        :class="{ active: view.pure }"
        :title="
          view.pure
            ? '退出纯净模式（恢复侧栏面板与局势图）'
            : '纯净模式：收起右侧面板与局势图，棋盘最大化'
        "
        @click="view.togglePure()"
      >
        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M9 3H3v6" />
          <path d="M15 3h6v6" />
          <path d="M21 15v6h-6" />
          <path d="M3 15v6h6" />
        </svg>
        <span class="nav-label">纯净</span>
      </button>
    </div>

    <div class="nav-foot">
      <button
        class="nav-tool"
        type="button"
        :title="`主题：${theme.label}（点击切换 跟随系统 / 浅色 / 深色）`"
        aria-label="切换主题"
        @click="theme.cycle"
      >
        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <template v-if="theme.mode === 'light'">
            <circle cx="12" cy="12" r="4.2" />
            <path d="M12 2v2.4M12 19.6v2.4M2 12h2.4M19.6 12h2.4M4.9 4.9l1.7 1.7M17.4 17.4l1.7 1.7M19.1 4.9l-1.7 1.7M6.6 17.4l-1.7 1.7" />
          </template>
          <template v-else-if="theme.mode === 'dark'">
            <path d="M20.2 14.3a8.2 8.2 0 1 1-10.5-10.5 6.6 6.6 0 0 0 10.5 10.5Z" />
          </template>
          <template v-else>
            <rect x="3" y="4" width="18" height="13" rx="2" />
            <path d="M8 21h8M12 17v4" />
            <path d="M12 4v13" opacity="0.45" />
          </template>
        </svg>
        <span class="nav-label">主题</span>
      </button>

      <button
        class="nav-tool"
        type="button"
        :title="`音效开关（当前：${soundOn ? '开' : '关'}）`"
        :aria-label="soundOn ? '关闭音效' : '开启音效'"
        @click="toggleSound"
      >
        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M4 9v6h4l5 4V5L8 9z" />
          <path v-if="soundOn" d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" />
          <path v-else d="M17 9l4 6M21 9l-4 6" />
        </svg>
        <span class="nav-label">音效</span>
      </button>

      <button
        class="nav-tool"
        type="button"
        title="在 GitHub 上查看源码"
        aria-label="GitHub"
        @click="openGithub"
      >
        <svg class="nav-icon nav-icon--brand" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M10.226 17.284c-2.965-.36-5.054-2.493-5.054-5.256 0-1.123.404-2.336 1.078-3.144-.292-.741-.247-2.314.09-2.965.898-.112 2.111.36 2.83 1.01.853-.269 1.752-.404 2.853-.404 1.1 0 1.999.135 2.807.382.696-.629 1.932-1.1 2.83-.988.315.606.36 2.179.067 2.942.72.854 1.101 2 1.101 3.167 0 2.763-2.089 4.852-5.098 5.234.763.494 1.28 1.572 1.28 2.807v2.336c0 .674.561 1.056 1.235.786 4.066-1.55 7.255-5.615 7.255-10.646C23.5 6.188 18.334 1 11.978 1 5.62 1 .5 6.188.5 12.545c0 4.986 3.167 9.12 7.435 10.669.606.225 1.19-.18 1.19-.786V20.63a2.9 2.9 0 0 1-1.078.224c-1.483 0-2.359-.808-2.987-2.313-.247-.607-.517-.966-1.034-1.033-.27-.023-.359-.135-.359-.27 0-.27.45-.471.898-.471.652 0 1.213.404 1.797 1.235.45.651.921.943 1.483.943.561 0 .92-.202 1.437-.719.382-.381.674-.718.944-.943"
          />
        </svg>
        <span class="nav-label">GitHub</span>
      </button>

      <button
        class="nav-tool"
        type="button"
        :class="{ active: settingsOpen }"
        title="设置（棋盘、引擎、连线、关于）"
        aria-label="设置"
        @click="emit('open-settings')"
      >
        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
          <circle cx="16" cy="7" r="2" />
          <circle cx="8" cy="17" r="2" />
        </svg>
        <span class="nav-label">设置</span>
      </button>
    </div>
  </nav>
</template>

<style scoped>
/* 左侧竖排导航：顶部是页面入口，底部是主题 / 音效 / GitHub / 设置。
   整列贴住窗口的左、上、下三边（四角不做圆角），右侧用 1px 分隔线与正文分开。 */
.side-nav {
  flex: none;
  width: 52px;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 3px;
  padding: 8px 3px 6px;
  border-radius: 0;
  background: var(--bg-panel);
  border: 0;
  border-right: 1px solid var(--border);
  /* 按钮多了以后窗口变矮时允许整列滚动，滚动条本身不显示 */
  overflow-x: hidden;
  overflow-y: auto;
  scrollbar-width: none;
}

.side-nav::-webkit-scrollbar {
  width: 0;
  height: 0;
}

.nav-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

/* 页面入口下面这组操作入口，用一条细分隔线和页面入口分开 */
.nav-sub {
  margin-top: 3px;
}

/* 组与组之间的细分隔线：与 .nav-sep 同款，两侧内缩 3px，不顶到栏边
   （下边距按各组 gap 折算，让线和按钮之间的空隙和原来一致） */
.nav-sub::before,
.nav-foot::before {
  content: "";
  display: block;
  height: 0;
  margin: 0 3px;
  border-top: 1px solid var(--divider);
}

.nav-sub::before {
  margin-bottom: 2px;
}

.nav-foot::before {
  margin-bottom: 3px;
}

/* 组内细分隔线：和 .nav-sub 顶部那条同款，两侧略内缩，夹在连线类操作与「纯净」之间 */
.nav-sep {
  height: 0;
  margin: 4px 3px;
  border-top: 1px solid var(--divider);
}

/* 顶部页面入口与底部工具按钮共用同一套外观：图标在上、文字在下，
   悬停与选中态一致，底部那组只是贴住栏底 */
.nav-item,
.nav-tool {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 7px 1px 6px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: none;
  color: var(--fg-dim);
  font: inherit;
  cursor: pointer;
  transition: color 0.16s ease, background 0.16s ease, border-color 0.16s ease,
    box-shadow 0.16s ease;
}

.nav-item:not(:disabled):hover,
.nav-tool:not(:disabled):hover {
  background: var(--bg-hover);
  color: var(--fg);
}

.nav-item:disabled {
  opacity: 0.42;
  cursor: default;
}

.nav-item:focus-visible,
.nav-tool:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.nav-item.active,
.nav-tool.active,
.nav-item.mode-auto {
  border-color: rgba(var(--state-blue-rgb), 0.5);
  background: linear-gradient(
    180deg,
    rgba(var(--state-blue-rgb), 0.2),
    rgba(var(--state-blue-rgb), 0.06)
  );
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
  color: var(--state-blue-fg);
}

/* 连线模式为「自动走子」时用青色，和工具栏那颗按钮同一套语义 */
.nav-item.mode-auto {
  border-color: rgba(var(--state-cyan-rgb), 0.5);
  background: linear-gradient(
    180deg,
    rgba(var(--state-cyan-rgb), 0.2),
    rgba(var(--state-cyan-rgb), 0.06)
  );
  color: var(--state-cyan-fg);
}

/* 观战推演：琥珀色提示「本地已偏离实战局面」，和青色的自动走子区分开。
   呼吸光晕做二次强提醒：一眼能看到「还在推演、实战在走」。 */
.nav-item.deviating {
  border-color: rgba(224, 163, 58, 0.5);
  background: linear-gradient(
    180deg,
    rgba(224, 163, 58, 0.2),
    rgba(224, 163, 58, 0.06)
  );
  color: var(--warn);
  animation: nav-deviating-glow 1.9s ease-in-out infinite;
}

@keyframes nav-deviating-glow {
  0%,
  100% {
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06),
      0 0 0 rgba(224, 163, 58, 0);
  }
  50% {
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06),
      0 0 9px rgba(224, 163, 58, 0.5);
  }
}

/* 推演期间实战已走的步数：右上角角标常驻并闪动，做「回实战」的强提醒 */
.nav-dot {
  position: absolute;
  top: 1px;
  right: 1px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 7px;
  background: rgba(224, 163, 58, 0.92);
  color: #1d1508;
  font-size: 9px;
  font-weight: 600;
  line-height: 14px;
  text-align: center;
  animation: nav-dot-blink 1.1s ease-in-out infinite;
}

@keyframes nav-dot-blink {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
    box-shadow: 0 0 0 0 rgba(224, 163, 58, 0.55);
  }
  50% {
    opacity: 0.4;
    transform: scale(0.88);
    box-shadow: 0 0 0 4px rgba(224, 163, 58, 0);
  }
}

/* 关闭系统动效时保留静态琥珀色，不做闪烁 */
@media (prefers-reduced-motion: reduce) {
  .nav-item.deviating,
  .nav-dot {
    animation: none;
  }
}

/* 选中项左侧那条细指示线，和工具栏的底部指示线同一套语义 */
.nav-item.active::before,
.nav-tool.active::before,
.nav-item.mode-auto::before {
  content: "";
  position: absolute;
  left: 0;
  top: 50%;
  width: 2px;
  height: 24px;
  border-radius: 2px;
  background: var(--state-blue-fg);
  box-shadow: 0 0 6px rgba(var(--state-blue-rgb), 0.6);
  transform: translateY(-50%);
}

.nav-item.mode-auto::before {
  background: var(--state-cyan-fg);
  box-shadow: 0 0 6px rgba(var(--state-cyan-rgb), 0.6);
}

.nav-item.active .nav-label,
.nav-tool.active .nav-label,
.nav-item.mode-auto .nav-label {
  color: inherit;
}

.nav-icon {
  width: 24px;
  height: 24px;
  flex: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* 品牌图标（GitHub）本身是实心轮廓，改成填充并略收尺寸 */
.nav-icon--brand {
  width: 23px;
  height: 23px;
  fill: currentColor;
  stroke: none;
}

.nav-label {
  font-size: 10px;
  line-height: 1.3;
  letter-spacing: 0.2px;
  white-space: nowrap;
}

.nav-foot {
  margin-top: auto;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 3px;
}
</style>
