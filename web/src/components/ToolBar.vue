<script setup lang="ts">
import { computed, ref } from "vue";
import { confirm, message, open, save } from "@tauri-apps/plugin-dialog";
import { ipc } from "../services/ipc";
import { useEngineStore } from "../stores/engine";
import { useGameStore } from "../stores/game";
import { useManualStore } from "../stores/manual";

const game = useGameStore();
const engine = useEngineStore();
const manual = useManualStore();
const recognizing = ref(false);

const canSave = computed(
  () => game.history.length > 0 && !manual.open && !manual.saving
);
const sideDisabled = computed(
  () => !game.ready || !engine.selected || manual.open
);

function restart() {
  manual.close();
  void game.restart();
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
      :disabled="!game.ready || game.autoPlaying"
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
  </div>
</template>

<style scoped>
.tool-buttons-container {
  width: 100%;
  height: 54px;
  display: flex;
  align-items: center;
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
