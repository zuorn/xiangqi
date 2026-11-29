<script setup lang="ts">
import { computed, ref } from "vue";
import { confirm, message, open, save } from "@tauri-apps/plugin-dialog";
import LinkPanel from "./LinkPanel.vue";
import { ipc } from "../services/ipc";
import { isSoundEnabled, setSoundEnabled } from "../services/sound";
import { useEngineStore } from "../stores/engine";
import { useGameStore } from "../stores/game";
import { useLinkStore } from "../stores/link";
import { useManualStore } from "../stores/manual";

const game = useGameStore();
const engine = useEngineStore();
const link = useLinkStore();
const manual = useManualStore();
const recognizing = ref(false);
const showLinkSettings = ref(false);
const soundOn = ref(isSoundEnabled());

function toggleSound() {
  soundOn.value = !soundOn.value;
  setSoundEnabled(soundOn.value);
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

async function importPgn() {
  try {
    const path = await open({
      multiple: false,
      directory: false,
      title: "打开棋谱",
      filters: [{ name: "PGN 棋谱", extensions: ["pgn"] }]
    });
    if (typeof path === "string" && path) {
      await stopLink();
      await manual.openFile(path);
    }
  } catch (e) {
    manual.error = String(e);
  }
}

async function importBoardImage() {
  try {
    const path = await open({
      multiple: false,
      directory: false,
      title: "图片识局",
      filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "bmp"] }]
    });
    if (typeof path !== "string" || !path) return;
    await stopLink();
    recognizing.value = true;
    const result = await ipc.recognizeImage(path);
    if (!result.valid) {
      const ok = await confirm(
        "检测到局面不合法，可能会导致引擎退出或者崩溃，是否继续？",
        { title: "提示", kind: "warning" }
      );
      if (!ok) return;
    }
    manual.close();
    await game.load(result.fen);
  } catch (e) {
    await message(String(e), { title: "图片识局失败", kind: "error" });
  } finally {
    recognizing.value = false;
  }
}

async function saveGame(asNew: boolean) {  try {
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
</script>

<template>
  <div class="tool-buttons-container tool-buttons-container--labels">
    <button class="tool-btn-outer" type="button" @click="restart">
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 5v14M5 12h14" />
      </svg>
      <span class="tool-btn-label">新局</span>
    </button>
    <button
      class="tool-btn-outer"
      type="button"
      :disabled="manual.loading"
      @click="importPgn"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 4v10M8 10l4 4 4-4" />
        <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
      </svg>
      <span class="tool-btn-label">{{ manual.loading ? "打开中" : "导入" }}</span>
    </button>
    <button
      class="tool-btn-outer"
      type="button"
      :disabled="!canSave"
      @click="saveGame(false)"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 3h11l3 3v15H5z" />
        <path d="M8 3v5h7V3" />
        <path d="M8 14h8v7H8z" />
      </svg>
      <span class="tool-btn-label">保存</span>
    </button>
    <button
      class="tool-btn-outer"
      type="button"
      :disabled="!canSave"
      @click="saveGame(true)"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 3h11l3 3v8M5 3v18h7" />
        <path d="M8 3v5h7V3" />
        <path d="M18 14v7M14.5 17.5h7" />
      </svg>
      <span class="tool-btn-label">另存为</span>
    </button>
    <span class="tool-btn-divider"></span>
    <button
      class="tool-btn-outer"
      type="button"
      :class="{ active: game.engineRed }"
      :disabled="sideDisabled"
      @click="game.toggleEngineSide('red')"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="8" />
        <circle cx="12" cy="12" r="3" />
      </svg>
      <span class="tool-btn-label">引擎执红</span>
    </button>
    <button
      class="tool-btn-outer"
      type="button"
      :class="{ active: game.engineBlack }"
      :disabled="sideDisabled"
      @click="game.toggleEngineSide('black')"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="8" />
        <circle cx="12" cy="12" r="3" />
      </svg>
      <span class="tool-btn-label">引擎执黑</span>
    </button>
    <span class="tool-btn-divider"></span>
    <button
      class="tool-btn-outer"
      type="button"
      :class="{ active: engine.analyzing }"
      :disabled="!game.ready || game.autoPlaying || link.running"
      @click="toggleAnalyze"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 19V5M4 19h16" />
        <path d="M8 15l4-5 3 3 5-7" />
      </svg>
      <span class="tool-btn-label">分析</span>
    </button>
    <button
      class="tool-btn-outer"
      type="button"
      :disabled="!engine.awaitingMove"
      @click="engine.moveNow()"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M8 5l11 7-11 7z" />
      </svg>
      <span class="tool-btn-label">立即出着</span>
    </button>
    <span class="tool-btn-divider"></span>
    <button
      class="tool-btn-outer"
      type="button"
      :disabled="recognizing || manual.loading"
      @click="importBoardImage"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <circle cx="9" cy="9.5" r="1.6" />
        <path d="M4 17l5-5 3.5 3.5L16 11l4 4" />
      </svg>
      <span class="tool-btn-label">{{ recognizing ? "识别中" : "识局" }}</span>
    </button>
    <button
      class="tool-btn-outer"
      type="button"
      :class="{ active: game.flipped }"
      :disabled="!game.ready"
      title="翻转棋盘"
      @click="game.toggleFlip()"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M20 9a8 8 0 0 0-14-4M4 5v4h4" />
        <path d="M4 15a8 8 0 0 0 14 4M20 19v-4h-4" />
      </svg>
      <span class="tool-btn-label">翻转</span>
    </button>
    <span class="tool-btn-divider"></span>
    <button
      class="tool-btn-outer"
      type="button"
      :title="`连线模式：${linkModeLabel}（点击切换）`"
      @click="toggleLinkMode"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M8 4v16M8 20l-3-3M8 20l3-3" />
        <path d="M16 20V4M16 4l-3 3M16 4l3 3" />
      </svg>
      <span class="tool-btn-label">{{ linkModeLabel }}</span>
    </button>
    <button
      class="tool-btn-outer"
      type="button"
      :class="{ active: link.running }"
      :disabled="!game.ready || manual.open || recognizing"
      :title="link.running ? '停止连线' : '连线目标窗口'"
      @click="link.toggle()"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="7" />
        <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
      </svg>
      <span class="tool-btn-label">{{ link.running ? "停止" : "连线" }}</span>
    </button>
    <button
      class="tool-btn-outer"
      type="button"
      @click="showLinkSettings = true"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
        <circle cx="16" cy="7" r="2" />
        <circle cx="8" cy="17" r="2" />
      </svg>
      <span class="tool-btn-label">连线设置</span>
    </button>
    <button
      class="tool-btn-outer"
      type="button"
      :title="`音效开关（当前：${soundOn ? '开' : '关'}）`"
      @click="toggleSound"
    >
      <svg class="tool-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 9v6h4l5 4V5L8 9z" />
        <path v-if="soundOn" d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" />
        <path v-else d="M17 9l4 6M21 9l-4 6" />
      </svg>
      <span class="tool-btn-label">{{ soundOn ? "音效" : "静音" }}</span>
    </button>
  </div>
  <LinkPanel v-if="showLinkSettings" @close="showLinkSettings = false" />
</template>

<style scoped>
.tool-buttons-container {
  width: 100%;
  height: 54px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid #3a3d43;
}

.tool-btn-outer {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  width: 64px;
  height: 42px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: none;
  color: var(--fg);
  font: inherit;
  cursor: pointer;
}

.tool-btn-outer:hover {
  background: #232427;
}

.tool-btn-outer.active {
  border-color: var(--accent);
  background: rgba(200, 64, 47, 0.15);
  color: #fff;
}

.tool-btn-outer:disabled {
  opacity: 0.4;
  cursor: default;
}

.tool-btn-outer:disabled:hover {
  background: none;
}

.tool-btn-icon {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.tool-btn-label {
  font-size: 11px;
  color: var(--fg-dim);
  white-space: nowrap;
}

.tool-btn-outer:hover .tool-btn-label,
.tool-btn-outer.active .tool-btn-label {
  color: var(--fg);
}

.tool-btn-divider {
  width: 1px;
  height: 28px;
  margin: 0 4px;
  background: #3a3d43;
}
</style>
