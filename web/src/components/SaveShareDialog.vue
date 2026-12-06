<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { save } from "@tauri-apps/plugin-dialog";
import { manualIpc, type ManualExport } from "../services/manual";
import { copyText } from "../services/clipboard";
import { useGameStore } from "../stores/game";
import { useManualStore } from "../stores/manual";
import { useSettingsStore } from "../stores/settings";
import { pieceStyleOf } from "../services/pieceTheme";

const props = defineProps<{
  /** 触发按钮的位置；传入后面板锚定在按钮下方，否则居中弹出 */
  anchor?: DOMRect;
}>();

const emit = defineEmits<{ close: [] }>();

const game = useGameStore();
const manual = useManualStore();
const prefs = useSettingsStore();

/** 导出图片 / 动图时用的棋子皮肤（Rust 侧按这套贴图绘制棋子）。 */
const pieceSkinId = computed(() => pieceStyleOf(prefs.skin.piece).skinId || undefined);

const exporting = ref(false);
const copied = ref("");
const notice = ref("");
const exportData = ref<ManualExport | null>(null);

/** 面板定位：默认居中；有锚点时贴在按钮下方，宽度与按钮列对齐。
    按钮靠近窗口底部（纯净模式下工具栏就在棋盘下方最底端）时，改到按钮上方展开，
    否则面板会跑到窗口外。 */
const panelStyle = computed(() => {
  const a = props.anchor;
  if (!a) return {};
  const width = Math.max(340, a.width);
  const left = Math.min(a.left, window.innerWidth - width - 16);
  const GAP = 8;
  const below = a.bottom + GAP;
  const spaceBelow = window.innerHeight - below;
  const spaceAbove = a.top - GAP;
  if (spaceBelow < 320 && spaceAbove > spaceBelow) {
    return {
      bottom: `${window.innerHeight - a.top + GAP}px`,
      left: `${Math.max(16, left)}px`,
      width: `${width}px`
    };
  }
  return { top: `${below}px`, left: `${Math.max(16, left)}px`, width: `${width}px` };
});

/** 棋谱标题：已打开棋谱用其文件名，否则按对局着法数生成未命名棋谱 */
const title = computed(() => {
  if (manual.open && manual.name) return manual.name;
  return "未命名棋谱";
});

const stepLabel = computed(() => {
  const n = game.history.length;
  if (!game.dirty) return "已保存";
  return n > 0 ? `还没保存 · ${n} 步` : "还没保存";
});

const canExport = computed(
  () => game.ready && !manual.open && !manual.saving
);

const COPY_ITEMS: { key: string; label: string; text: () => string }[] = [
  { key: "text", label: "文字棋谱", text: () => exportData.value?.text.trim() ?? "" },
  { key: "fen", label: "FEN", text: () => exportData.value?.currentFen ?? game.fen },
  {
    key: "fen-moves",
    label: "FEN + 着法",
    text: () => exportData.value?.fenMoves ?? ""
  },
  { key: "dongping", label: "东萍", text: () => exportData.value?.dongping ?? "" }
];

const FILE_FORMATS: {
  key: string;
  label: string;
  ext: string;
}[] = [
  { key: "pgn", label: "PGN", ext: "pgn" },
  { key: "txq", label: "TXQ", ext: "txq" },
  { key: "xqf", label: "XQF", ext: "xqf" },
  { key: "cbr", label: "CBR", ext: "cbr" }
];

async function loadExport() {
  if (!canExport.value) {
    exportData.value = null;
    return;
  }
  try {
    exportData.value = await manualIpc.export(game.startFen, game.history);
  } catch (e) {
    notice.value = String(e);
    exportData.value = null;
  }
}

onMounted(() => void loadExport());
watch(
  () => [game.historyVersion, game.ready],
  () => void loadExport()
);

function flashCopied(key: string) {
  copied.value = key;
  window.setTimeout(() => {
    if (copied.value === key) copied.value = "";
  }, 1400);
}

async function doCopy(key: string, label: string) {
  const item = COPY_ITEMS.find((i) => i.key === key);
  const text = item?.text() ?? "";
  if (!text) {
    notice.value = "当前局面无可复制内容";
    return;
  }
  const ok = await copyText(text);
  if (ok) {
    flashCopied(key);
    notice.value = `已复制${label}`;
  } else {
    notice.value = "复制失败，请手动选择复制";
  }
}

/** 保存到我的棋谱：沿用现有 PGN 落盘逻辑 */
async function saveToLibrary() {
  if (!canExport.value) return;
  exporting.value = true;
  try {
    const ok = await manual.saveToDialog("对局.pgn");
    if (ok) notice.value = `已保存：${manual.fileName || "对局"}`;
    else if (manual.error) notice.value = manual.error;
  } finally {
    exporting.value = false;
  }
}

/** 图片：直接把当前棋盘画布导出 PNG 并落盘 */
async function exportImage() {
  if (!canExport.value) return;
  exporting.value = true;
  try {
    const path = await save({
      title: "保存局面图片",
      defaultPath: "局面.png",
      filters: [{ name: "PNG 图片", extensions: ["png"] }]
    });
    if (typeof path !== "string" || !path) return;
    const target = /\.png$/i.test(path) ? path : `${path}.png`;
    await manualIpc.exportPng(game.rows, target, 2, pieceSkinId.value);
    notice.value = `图片已保存：${target.split(/[\\/]/).pop()}`;
  } catch (e) {
    notice.value = String(e);
  } finally {
    exporting.value = false;
  }
}

/** 动图：把逐步局面导出为 GIF */
async function exportAnimation() {
  if (!canExport.value) return;
  if (!exportData.value || exportData.value.frames.length <= 1) {
    notice.value = "还没有着法，无法生成动图";
    return;
  }
  exporting.value = true;
  try {
    const path = await save({
      title: "保存对局动图",
      defaultPath: "对局.gif",
      filters: [{ name: "GIF 动图", extensions: ["gif"] }]
    });
    if (typeof path !== "string" || !path) return;
    const target = /\.gif$/i.test(path) ? path : `${path}.gif`;
    await manualIpc.exportGif(exportData.value.frames, target, 600, 2, pieceSkinId.value);
    notice.value = `动图已保存：${target.split(/[\\/]/).pop()}`;
  } catch (e) {
    notice.value = String(e);
  } finally {
    exporting.value = false;
  }
}

/** 存成文件：按所选格式弹保存框，走对应后端导出 */
async function saveAsFile(format: { key: string; label: string; ext: string }) {
  if (!canExport.value) return;
  exporting.value = true;
  try {
    const path = await save({
      title: "保存棋谱",
      defaultPath: `对局.${format.ext}`,
      filters: [{ name: `${format.label} 棋谱`, extensions: [format.ext] }]
    });
    if (typeof path !== "string" || !path) return;
    const target = new RegExp(`\\.${format.ext}$`, "i").test(path)
      ? path
      : `${path}.${format.ext}`;
    await manualIpc.saveAs(game.startFen, game.history, target);
    game.markSaved(target);
    notice.value = `已保存：${target.split(/[\\/]/).pop()}`;
  } catch (e) {
    notice.value = String(e);
  } finally {
    exporting.value = false;
  }
}

async function copyBoardImage() {
  if (!canExport.value) return;
  notice.value = "图片复制暂不可用，请用「图片」导出";
}
</script>

<template>
  <div class="save-overlay" @click.self="emit('close')">
    <div class="save-card" role="dialog" aria-label="保存 / 分享" :style="panelStyle">
      <header class="save-head">
        <h3 class="save-title">
          保存 / 分享
          <span class="save-help" title="把当前对局保存到本机或生成可分享的链接、图片">?</span>
        </h3>
        <button class="save-close" type="button" aria-label="关闭" @click="emit('close')">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6">
            <path d="m3 3 10 10M13 3 3 13" />
          </svg>
        </button>
      </header>

      <div class="save-body">
        <!-- 棋谱摘要 -->
        <section class="summary">
          <div class="summary-thumb" aria-hidden="true">
            <svg viewBox="0 0 48 48" class="summary-board">
              <rect x="4" y="4" width="40" height="40" rx="4" fill="var(--bg-sunken)" />
              <g stroke="var(--fg-dim)" stroke-width="1">
                <path d="M12 12h24M12 20h24M12 28h24M12 36h24" />
                <path d="M12 12v24M20 12v24M28 12v24M36 12v24" />
              </g>
              <circle cx="16" cy="16" r="3.4" fill="var(--danger)" />
              <circle cx="32" cy="32" r="3.4" fill="var(--fg)" />
            </svg>
          </div>
          <div class="summary-meta">
            <div class="summary-name">{{ title }}</div>
            <div class="summary-sub">{{ stepLabel }}</div>
          </div>
        </section>

        <button
          class="primary-btn"
          type="button"
          :disabled="!canExport || exporting"
          @click="saveToLibrary"
        >
          保存到我的棋谱
        </button>

        <!-- 复制 -->
        <section class="copy-section">
          <div class="section-title">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
              <rect x="9" y="9" width="11" height="11" rx="2" />
              <path d="M5 15V6a2 2 0 0 1 2-2h9" />
            </svg>
            复制
          </div>
          <div class="copy-chips">
            <button
              v-for="item in COPY_ITEMS"
              :key="item.key"
              type="button"
              class="chip"
              :class="{ active: copied === item.key }"
              :disabled="!canExport"
              @click="doCopy(item.key, item.label)"
            >
              {{ copied === item.key ? "已复制" : item.label }}
            </button>
            <button
              type="button"
              class="chip"
              :disabled="!canExport"
              @click="copyBoardImage"
            >
              图片
            </button>
          </div>
        </section>

        <!-- 存成文件：图片 / 动图在前，棋谱格式在后 -->
        <section class="file-section">
          <div class="section-title">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
              <path d="M12 3v12m0 0 4-4m-4 4-4-4" />
              <path d="M4 19h16" />
            </svg>
            存成文件
          </div>
          <div class="file-grid">
            <button
              type="button"
              class="file-card"
              :disabled="!canExport"
              @click="exportImage"
            >
              <span class="file-thumb">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                  <rect x="3" y="4" width="18" height="16" rx="2" />
                  <circle cx="9" cy="9.5" r="1.6" />
                  <path d="m4 17 5-5 3.5 3.5L16 11l4 4" />
                </svg>
              </span>
              <span class="file-label">图片</span>
            </button>
            <button
              type="button"
              class="file-card"
              :disabled="!canExport"
              @click="exportAnimation"
            >
              <span class="file-thumb">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                  <path d="M6 4.5 19 12 6 19.5z" />
                </svg>
              </span>
              <span class="file-label">动图</span>
            </button>
            <button
              v-for="f in FILE_FORMATS"
              :key="f.key"
              type="button"
              class="file-card"
              :disabled="!canExport"
              @click="saveAsFile(f)"
            >
              <span class="file-thumb">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                  <path d="M6 3h8l4 4v14H6z" />
                  <path d="M14 3v4h4" />
                </svg>
              </span>
              <span class="file-label">{{ f.label }}</span>
            </button>
          </div>
        </section>

        <p v-if="notice" class="save-notice">{{ notice }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.save-overlay {
  position: fixed;
  inset: 0;
  z-index: 1400;
  background: transparent;
}

.save-card {
  position: absolute;
  width: 380px;
  max-height: 84vh;
  display: flex;
  flex-direction: column;
  padding: 16px;
  border-radius: 12px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  box-shadow: var(--modal-shadow);
}

.save-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.save-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.save-help {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 1px solid var(--border-strong);
  color: var(--fg-dim);
  font-size: 11px;
  cursor: help;
}

.save-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--fg-dim);
  cursor: pointer;
}

.save-close:hover {
  background: var(--bg-hover);
  color: var(--fg);
}

.save-close svg {
  width: 15px;
  height: 15px;
}

.save-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 0;
  overflow-y: auto;
}

/* 摘要 */
.summary {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px;
  border-radius: 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
}

.summary-thumb {
  flex: none;
}

.summary-board {
  width: 44px;
  height: 44px;
  display: block;
}

.summary-meta {
  min-width: 0;
}

.summary-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--fg-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.summary-sub {
  margin-top: 2px;
  font-size: 12px;
  color: var(--fg-dim);
}

.primary-btn {
  height: 42px;
  border: none;
  border-radius: 9px;
  background: var(--link-fg);
  color: #fff;
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: filter 0.16s ease;
}

.primary-btn:hover:not(:disabled) {
  filter: brightness(1.08);
}

.primary-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

/* 存成文件网格：图片 / 动图 / 棋谱格式 */

/* 复制区 */
.copy-section,
.file-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.section-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--fg-dim);
}

.section-title svg {
  width: 15px;
  height: 15px;
}

.copy-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.chip {
  padding: 6px 13px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-elevated);
  color: var(--fg);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.chip:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}

.chip.active {
  border-color: var(--link-fg);
  background: var(--chip-bg);
  color: var(--chip-fg);
}

.chip:disabled {
  opacity: 0.45;
  cursor: default;
}

/* 文件格式 */
.file-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
}

.file-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 12px 4px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-elevated);
  color: var(--fg);
  font: inherit;
  cursor: pointer;
}

.file-card:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}

.file-card:disabled {
  opacity: 0.45;
  cursor: default;
}

.file-thumb {
  display: inline-flex;
  color: var(--link-fg);
}

.file-thumb svg {
  width: 24px;
  height: 24px;
}

.file-label {
  font-size: 12px;
  color: var(--fg-dim);
}

.save-notice {
  margin: 0;
  font-size: 12px;
  color: var(--fg-dim);
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
