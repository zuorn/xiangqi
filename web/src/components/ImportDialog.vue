<script setup lang="ts">
import { computed, ref } from "vue";
import { open, confirm } from "@tauri-apps/plugin-dialog";
import { manualIpc } from "../services/manual";
import { readClipboardText } from "../services/clipboard";
import { ipc } from "../services/ipc";
import { useGameStore } from "../stores/game";
import { useManualStore } from "../stores/manual";

const props = defineProps<{
  /** 触发按钮的位置；传入后面板锚定在按钮下方，否则居中弹出 */
  anchor?: DOMRect;
}>();

const emit = defineEmits<{ close: [] }>();

const game = useGameStore();
const manual = useManualStore();

const importing = ref(false);
const notice = ref("");
const text = ref("");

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

/** 各入口对应的可识别文件扩展名 */
const FILE_FILTERS = [
  { name: "PGN / TXQ / XQF / CBR 棋谱", extensions: ["pgn", "txq", "xqf", "cbr"] }
];
const IMAGE_FILTERS = [
  { name: "图片", extensions: ["png", "jpg", "jpeg", "bmp"] }
];

function friendlyError(e: unknown): string {
  switch (String(e)) {
    case "bad_fen":
      return "起始局面无效";
    case "bad_move":
    case "illegal":
      return "含无法解析或不合法的着法";
    case "self_check":
      return "着法导致送将，无法回放";
    case "unparsed_text":
      return "无法识别这段文本，请粘贴 PGN、FEN 或中文记谱";
    case "empty_text":
      return "请先粘贴要导入的棋谱内容";
    default:
      return String(e).replace(/^Error: /, "");
  }
}

async function applyImport(fen: string, moves: string[], name?: string | null) {
  await manual.close();
  await game.importGame(fen, moves);
  if (game.error) {
    notice.value = game.error;
    return;
  }
  if (name) manual.name = name;
  notice.value = moves.length > 0 ? `已导入 ${moves.length} 步` : "已导入局面";
}

/** 选择棋谱文件并导入 */
async function pickFile() {
  if (importing.value) return;
  try {
    const path = await open({
      multiple: false,
      directory: false,
      title: "选择棋谱文件",
      filters: FILE_FILTERS
    });
    if (typeof path !== "string" || !path) return;
    importing.value = true;
    notice.value = "";
    const result = await manualIpc.importFile(path);
    await applyImport(result.fen, result.moves, result.name);
  } catch (e) {
    notice.value = friendlyError(e);
  } finally {
    importing.value = false;
  }
}

/** 选择棋盘图片，识别局面后载入 */
async function pickImage() {
  if (importing.value) return;
  try {
    const path = await open({
      multiple: false,
      directory: false,
      title: "选择棋盘图片",
      filters: IMAGE_FILTERS
    });
    if (typeof path !== "string" || !path) return;
    importing.value = true;
    notice.value = "";
    const result = await ipc.recognizeImage(path);
    if (!result.valid) {
      const ok = await confirm(
        "检测到局面不合法，可能会导致引擎退出或者崩溃，是否继续？",
        { title: "提示", kind: "warning" }
      );
      if (!ok) return;
    }
    await manual.close();
    await game.load(result.fen);
    if (game.error) {
      notice.value = game.error;
    } else {
      notice.value = "已识别图片局面";
    }
  } catch (e) {
    notice.value = String(e).replace(/^Error: /, "");
  } finally {
    importing.value = false;
  }
}

/** 从剪贴板读取文本填入输入框 */
async function pasteFromClipboard() {
  const clip = await readClipboardText();
  if (clip) {
    text.value = clip;
    notice.value = "已从剪贴板粘贴";
  } else {
    notice.value = "剪贴板为空或读取失败";
  }
}

/** 导入粘贴文本 */
async function importText() {
  if (importing.value) return;
  const value = text.value.trim();
  if (!value) {
    notice.value = "请先粘贴要导入的棋谱内容";
    return;
  }
  importing.value = true;
  notice.value = "";
  try {
    const result = await manualIpc.importText(value);
    await applyImport(result.fen, result.moves, result.name);
  } catch (e) {
    notice.value = friendlyError(e);
  } finally {
    importing.value = false;
  }
}
</script>

<template>
  <div class="import-overlay" @click.self="emit('close')">
    <div class="import-card" role="dialog" aria-label="导入棋谱" :style="panelStyle">
      <header class="import-head">
        <h3 class="import-title">导入棋谱</h3>
        <button class="import-close" type="button" aria-label="关闭" @click="emit('close')">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6">
            <path d="m3 3 10 10M13 3 3 13" />
          </svg>
        </button>
      </header>

      <div class="import-body">
        <div class="entry-grid">
          <button
            type="button"
            class="entry-card"
            :disabled="importing"
            @click="pickImage"
          >
            <span class="entry-icon icon-green">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <circle cx="9" cy="9.5" r="1.6" />
                <path d="m4 17 5-5 3.5 3.5L16 11l4 4" />
              </svg>
            </span>
            <span class="entry-label">识别图片</span>
          </button>
          <button
            type="button"
            class="entry-card"
            :disabled="importing"
            @click="pickFile"
          >
            <span class="entry-icon icon-orange">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
                <path d="M6 3h8l4 4v14H6z" />
                <path d="M14 3v4h4" />
              </svg>
            </span>
            <span class="entry-label">棋谱文件</span>
          </button>
        </div>

        <p class="entry-hint">也可以把图片直接拖进窗口，或按 Ctrl+V 粘贴截图</p>

        <!-- 文本粘贴区 -->
        <label class="text-label" for="import-text">或粘贴文字</label>
        <textarea
          id="import-text"
          v-model="text"
          class="import-textarea"
          placeholder="文字棋谱、FEN 或棋谱链接（支持 PGN、东萍片段、中文记谱）"
          rows="5"
          :disabled="importing"
        ></textarea>

        <div class="text-actions">
          <button
            type="button"
            class="ghost-btn"
            :disabled="importing"
            @click="pasteFromClipboard"
          >
            从剪贴板粘贴
          </button>
          <button
            type="button"
            class="primary-btn"
            :disabled="importing || !text.trim()"
            @click="importText"
          >
            {{ importing ? "导入中…" : "导入" }}
          </button>
        </div>

        <p v-if="notice" class="import-notice">{{ notice }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.import-overlay {
  position: fixed;
  inset: 0;
  z-index: 1400;
  background: transparent;
}

.import-card {
  position: absolute;
  width: 420px;
  max-width: 100%;
  max-height: 86vh;
  display: flex;
  flex-direction: column;
  padding: 18px;
  border-radius: 14px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  box-shadow: var(--modal-shadow);
}

.import-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}

.import-title {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
}

.import-close {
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

.import-close:hover {
  background: var(--bg-hover);
  color: var(--fg);
}

.import-close svg {
  width: 15px;
  height: 15px;
}

.import-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
}

.entry-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
}

.entry-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  padding: 12px 4px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-elevated);
  color: var(--fg);
  font: inherit;
  cursor: pointer;
}

.entry-card:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}

.entry-card:disabled {
  opacity: 0.5;
  cursor: default;
}

.entry-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: 10px;
}

.entry-icon svg {
  width: 22px;
  height: 22px;
}

.icon-blue { background: var(--chip-bg, #e8f1ff); color: var(--state-blue-fg, #2f6fed); }
.icon-green { background: #e8f6ee; color: #2fa860; }
.icon-red { background: #fbeaea; color: var(--danger, #d94848); }
.icon-orange { background: #fdf1e2; color: #e08a2e; }

.entry-label {
  font-size: 12px;
  color: var(--fg-dim);
}

.entry-hint {
  margin: 0;
  font-size: 12px;
  color: var(--fg-dim);
}

.text-label {
  font-size: 13px;
  color: var(--fg-dim);
}

.import-textarea {
  width: 100%;
  resize: vertical;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-elevated);
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  line-height: 1.5;
}

.import-textarea:focus {
  outline: none;
  border-color: var(--link-fg);
}

.text-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

.ghost-btn {
  padding: 8px 16px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--bg-elevated);
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.ghost-btn:hover:not(:disabled) {
  background: var(--bg-hover);
}

.ghost-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.primary-btn {
  height: 36px;
  padding: 0 20px;
  border: none;
  border-radius: 9px;
  background: var(--link-fg);
  color: #fff;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.primary-btn:hover:not(:disabled) {
  filter: brightness(1.08);
}

.primary-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.import-notice {
  margin: 0;
  font-size: 12px;
  color: var(--fg-dim);
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
