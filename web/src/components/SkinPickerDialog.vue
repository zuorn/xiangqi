<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { open } from "@tauri-apps/plugin-dialog";
import { useSettingsStore } from "../stores/settings";
import { inTauri } from "../services/ipc";
import { saveSkinImage, type SkinKind } from "../services/skin";
import {
  BOARD,
  BOARD_THEMES,
  boardSkinById,
  boardSkinValue,
  boardStyleOf,
  boardThemeById,
  themeValue
} from "../services/boardTheme";
import {
  DEFAULT_PIECE_SKIN_ID,
  PIECE_THEMES,
  pieceSkinById,
  pieceSkinValue,
  pieceStyleOf,
  pieceThemeById,
  pieceValue
} from "../services/pieceTheme";
import { BOARD_SKINS, PIECE_SKINS } from "../services/skins";
import BoardPreviewCanvas from "./BoardPreviewCanvas.vue";

/**
 * 更换棋具弹窗（棋盘 / 棋子共用）。
 * 版式参考皮肤商店：左侧大预览 + 名称/作者/当前信息 + 取消、使用这套；
 * 右侧搜索框、分类切换、卡片网格 + 关闭按钮。
 * 选中只改 pending，点「使用这套」才写入设置。
 */
const props = defineProps<{ kind: "board" | "piece"; current: string }>();
const emit = defineEmits<{ close: []; apply: [value: string] }>();

const prefs = useSettingsStore();
const kind = props.kind;

/**
 * 棋子的默认值：空串代表默认皮肤（八卦棋子）。
 * 老存档里若显式写着默认皮肤 id，也归一成空串，开弹窗时能直接选中「默认」。
 */
function normalizeSkinValue(value: string): string {
  return kind === "piece" && value === pieceSkinValue(DEFAULT_PIECE_SKIN_ID)
    ? ""
    : value;
}

const pending = ref(normalizeSkinValue(props.current ?? ""));
const query = ref("");
const filter = ref<"all" | "skin" | "builtin">("all");
const uploadBusy = ref(false);
const error = ref("");

interface PickItem {
  /** 写入设置的值 */
  value: string;
  title: string;
  /** skin=resources/skins 下的皮肤，builtin=程序化内置主题 */
  type: "skin" | "builtin";
}

const allItems = computed<PickItem[]>(() => {
  // 内置主题排在前面（与皮肤区分开）；默认棋子是皮肤里的「八卦棋子」，卡片带「默认」标记
  if (kind === "piece") {
    return [
      ...PIECE_THEMES.map((t) => ({
        value: pieceValue(t.id),
        title: t.name,
        type: "builtin" as const
      })),
      ...PIECE_SKINS.map((s) => ({
        // 默认皮肤的卡片写空串，选它就是回到默认值
        value:
          s.id === DEFAULT_PIECE_SKIN_ID ? "" : pieceSkinValue(s.id),
        title: s.title,
        type: "skin" as const
      }))
    ];
  }
  return [
    ...BOARD_THEMES.map((t) => ({
      value: themeValue(t.id),
      title: t.name,
      type: "builtin" as const
    })),
    ...BOARD_SKINS.map((s) => ({
      value: boardSkinValue(s.id),
      title: s.title,
      type: "skin" as const
    }))
  ];
});

const items = computed<PickItem[]>(() => {
  const q = query.value.trim().toLowerCase();
  return allItems.value.filter((it) => {
    if (filter.value !== "all" && it.type !== filter.value) return false;
    if (!q) return true;
    return it.title.toLowerCase().includes(q);
  });
});

function nameOf(forKind: "board" | "piece", value: string): string {
  if (forKind === "piece") {
    const style = pieceStyleOf(value);
    if (style.customSrc) return "自定义棋子";
    const skin = pieceSkinById(style.skinId);
    if (skin) return skin.title;
    return pieceThemeById(style.themeId)?.name ?? "默认棋子";
  }
  const style = boardStyleOf(value);
  if (style.customSrc) return "自定义棋盘";
  const skin = boardSkinById(style.skinId);
  if (skin) return skin.title;
  return boardThemeById(style.themeId)?.name ?? "默认棋盘";
}

const pendingName = computed(() => nameOf(kind, pending.value));
const currentName = computed(() => nameOf(kind, props.current));

/** 左侧预览：正在预览的一方用 pending，另一方沿用当前设置。 */
const previewBoard = computed(() =>
  kind === "board" ? pending.value : prefs.skin.board
);
const previewPiece = computed(() =>
  kind === "piece" ? pending.value : prefs.skin.piece
);

/** 卡片预览：棋盘卡片展示候选棋盘，棋子卡片沿用当前棋盘。 */
function cardBoard(item: PickItem): string {
  return kind === "board" ? item.value : prefs.skin.board;
}
function cardPiece(item: PickItem): string {
  return kind === "piece" ? item.value : prefs.skin.piece;
}

const KINGS: Array<[string, number, number]> = [
  ["K", 3, 1],
  ["k", 5, 1]
];

/** 棋子卡片：以第 1 行为中心取景，帅/将左右对称落在卡片中间。 */
const PIECE_CARD_BAND = { top: 0.15, bottom: 1.85 };
/** 棋子大预览：卡片更大，条带放宽一点，避免两枚棋子贴边。 */
const PIECE_PREVIEW_BAND = { top: 0, bottom: 2.9 };

/** 棋盘卡片/预览：展示中路河界一线（黑卒行—红兵行），比棋子特写更能看清底纹。 */
const BOARD_BAND = { top: 2.3, bottom: 6.6 };
const BOARD_PIECES: Array<[string, number, number]> = [
  ["p", 4, 3],
  ["P", 4, 6]
];

/** 整张棋盘：按棋盘坐标系覆盖 0..H 的完整纵向范围。 */
const FULL_BOARD_BAND = {
  top: -BOARD.POS / BOARD.PIECE,
  bottom: (BOARD.H - BOARD.POS) / BOARD.PIECE
};

const isBoard = computed(() => kind === "board");

/** 棋盘弹窗：左右两侧都完整显示整盘（contain 不裁切）；棋子弹窗仍用中部条带特写。 */
const previewBand = computed(() =>
  isBoard.value ? FULL_BOARD_BAND : PIECE_PREVIEW_BAND
);
const previewPieces = computed(() => (isBoard.value ? BOARD_PIECES : KINGS));
const previewFit = computed(() => (isBoard.value ? "contain" : "cover"));
const cardBand = computed(() => (isBoard.value ? FULL_BOARD_BAND : PIECE_CARD_BAND));
const cardPieces = computed(() => (isBoard.value ? BOARD_PIECES : KINGS));
const cardFit = computed(() => (isBoard.value ? "contain" : "cover"));

const title = computed(() => (kind === "board" ? "选择棋盘" : "选择棋子"));
const currentLine = computed(() => `当前：${currentName.value}`);

/** 应用选择。 */
function apply() {
  emit("apply", pending.value);
}

/** 上传自定义图片：与旧版「自定义」按钮同一套逻辑，只是入口搬进了弹窗。 */
async function uploadCustom() {
  error.value = "";
  try {
    let file: File | null = null;
    if (inTauri()) {
      const path = await open({
        multiple: false,
        directory: false,
        title: kind === "piece" ? "选择棋子图片" : "选择棋盘图片",
        filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }]
      });
      if (typeof path !== "string" || !path) return;
      file = await readFileByPath(path);
    } else {
      file = await pickFileViaInput();
    }
    if (!file) {
      error.value = "无法读取所选图片";
      return;
    }
    uploadBusy.value = true;
    const url = await saveSkinImage(kind as SkinKind, file);
    pending.value = url;
  } catch (e) {
    error.value = String(e);
  } finally {
    uploadBusy.value = false;
  }
}

async function readFileByPath(path: string): Promise<File | null> {
  try {
    const { readFile } = await import("@tauri-apps/plugin-fs");
    const bytes = await readFile(path);
    const name = path.split(/[\\/]/).pop() ?? "skin.png";
    return new File([bytes], name, { type: guessMime(name) });
  } catch {
    return null;
  }
}

function pickFileViaInput(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}

function guessMime(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  return "image/png";
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    e.stopPropagation();
    emit("close");
  }
}

onMounted(() => window.addEventListener("keydown", onKeydown, true));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeydown, true));
</script>

<template>
  <Teleport to="body">
    <div class="picker-mask" @mousedown.self="emit('close')">
      <div class="picker" role="dialog" aria-modal="true">
        <!-- 左侧：大预览 + 当前选择信息 -->
        <aside class="picker-aside">
          <h3 class="picker-aside__title">{{ title }}</h3>

          <div class="picker-preview" :class="{ 'picker-preview--board': isBoard }">
            <BoardPreviewCanvas
              :board-skin="previewBoard"
              :piece-skin="previewPiece"
              :band="previewBand"
              :preview-pieces="previewPieces"
              :fit="previewFit"
              :square="isBoard"
              :river-text="isBoard ? '楚河漢界' : 'RCHESS'"
            />
          </div>

          <div class="picker-aside__name">{{ pendingName }}</div>

          <div class="picker-aside__meta">
            <div>{{ currentLine }}</div>
            <div v-if="kind === 'piece'">棋盘：{{ nameOf('board', prefs.skin.board) }}</div>
            <div v-else>棋子：{{ nameOf('piece', prefs.skin.piece) }}</div>
          </div>

          <div class="picker-aside__actions">
            <button class="picker-btn" type="button" @click="emit('close')">取消</button>
            <button class="picker-btn picker-btn--primary" type="button" @click="apply">
              使用这套
            </button>
          </div>
        </aside>

        <!-- 右侧：搜索 + 卡片网格 -->
        <section class="picker-main">
          <header class="picker-head">
            <div class="picker-search">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="11" cy="11" r="6.5" />
                <path d="m16 16 4.5 4.5" />
              </svg>
              <input v-model="query" type="text" placeholder="搜索皮肤名称" />
            </div>
            <div class="picker-tabs">
              <button
                class="picker-tab"
                :class="{ on: filter === 'all' }"
                type="button"
                @click="filter = 'all'"
              >
                全部
              </button>
              <button
                class="picker-tab"
                :class="{ on: filter === 'skin' }"
                type="button"
                @click="filter = 'skin'"
              >
                皮肤
              </button>
              <button
                class="picker-tab"
                :class="{ on: filter === 'builtin' }"
                type="button"
                @click="filter = 'builtin'"
              >
                内置
              </button>
            </div>
            <button class="picker-close" type="button" aria-label="关闭" @click="emit('close')">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </header>

          <p v-if="error" class="picker-error">{{ error }}</p>

          <div class="picker-grid" :class="{ 'picker-grid--board': isBoard }">
            <button
              v-for="item in items"
              :key="item.value"
              class="picker-card"
              :class="{ on: item.value === pending }"
              type="button"
              @click="pending = item.value"
            >
              <span class="picker-card__art" :class="{ 'picker-card__art--board': isBoard }">
                <BoardPreviewCanvas
                  :board-skin="cardBoard(item)"
                  :piece-skin="cardPiece(item)"
                  :band="cardBand"
                  :preview-pieces="cardPieces"
                  :fit="cardFit"
                  :square="isBoard"
                  :river-text="isBoard ? '楚河漢界' : 'RCHESS'"
                />
              </span>
              <span class="picker-card__name">{{ item.title }}</span>
              <span class="picker-card__tag">{{
                item.type === "skin"
                  ? kind === "piece" && item.value === ""
                    ? "默认"
                    : "本地皮肤"
                  : "内置"
              }}</span>
            </button>

            <button class="picker-card picker-card--upload" type="button" @click="uploadCustom">
              <span
                class="picker-card__art picker-card__art--upload"
                :class="{ 'picker-card__art--board': isBoard }"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 16V5" />
                  <path d="m7.5 9 4.5-4.5L16.5 9" />
                  <path d="M4 17.5v1a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1" />
                </svg>
              </span>
              <span class="picker-card__name">{{ uploadBusy ? "处理中…" : "上传自定义图片" }}</span>
              <span class="picker-card__meta">
                <span class="picker-card__desc">
                  {{ kind === "piece" ? "一张材质图，自动圆裁" : "一张底图，自动配格线色" }}
                </span>
              </span>
              <span class="picker-card__tag">自定义</span>
            </button>
          </div>

          <div v-if="!items.length && !query.trim()" class="picker-empty">没有可用的皮肤</div>
          <div v-else-if="!items.length" class="picker-empty">没有匹配的皮肤</div>
        </section>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.picker-mask {
  position: fixed;
  inset: 0;
  z-index: 1400;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(12, 14, 16, 0.55);
  backdrop-filter: blur(2px);
}

.picker {
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  width: min(1120px, calc(100vw - 96px));
  height: min(720px, calc(100vh - 96px));
  overflow: hidden;
  border-radius: 18px;
  background: #f4f5f7;
  box-shadow: 0 24px 80px rgba(0, 0, 0, 0.28);
}

.picker-aside {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 22px 22px 18px;
  background: #fbfbfc;
  border-right: 1px solid #e8e9ec;
}

.picker-aside__title {
  margin: 0 0 4px;
  font-size: 15px;
  font-weight: 600;
  color: #2a2f36;
}

.picker-preview {
  height: 200px;
  overflow: hidden;
  border-radius: 14px;
  background: #eceef1;
}
/* 棋盘整盘预览：预览框按棋盘比例收窄，棋盘正好铺满，不出现左右空边 */
.picker-preview--board {
  height: 220px;
  width: 199px;
  align-self: center;
  border-radius: 0;
}

.picker-aside__name {
  margin-top: 4px;
  font-size: 22px;
  font-weight: 700;
  color: #20242a;
  letter-spacing: 0.5px;
}

.picker-aside__meta {
  display: grid;
  gap: 4px;
  font-size: 12px;
  color: #6d737c;
}

.picker-aside__actions {
  display: flex;
  gap: 10px;
  margin-top: auto;
  padding-top: 12px;
}

.picker-btn {
  flex: 1;
  height: 38px;
  border: 1px solid #dfe2e7;
  border-radius: 999px;
  background: #fff;
  color: #33383f;
  font-size: 13px;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s;
}
.picker-btn:hover {
  background: #f3f4f6;
}
.picker-btn--primary {
  border-color: #2f6fed;
  background: #2f6fed;
  color: #fff;
  font-weight: 600;
}
.picker-btn--primary:hover {
  background: #2a63d6;
}

.picker-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 16px 18px 12px;
  gap: 12px;
}

.picker-head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.picker-search {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 12px;
  border-radius: 999px;
  background: #fff;
  border: 1px solid #e2e4e9;
}
.picker-search svg {
  width: 16px;
  height: 16px;
  flex: none;
  fill: none;
  stroke: #9aa0a8;
  stroke-width: 1.8;
}
.picker-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  font-size: 13px;
  color: #2a2f36;
}
.picker-search input::placeholder {
  color: #a9aeb6;
}

.picker-tabs {
  display: flex;
  gap: 2px;
  padding: 3px;
  border-radius: 999px;
  background: #eceef1;
}
.picker-tab {
  padding: 5px 12px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: #6b717a;
  font-size: 12px;
  cursor: pointer;
}
.picker-tab.on {
  background: #fff;
  color: #23272d;
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
}

.picker-close {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  flex: none;
  border: 0;
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
}
.picker-close:hover {
  background: #e9ebef;
}
.picker-close svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: #7d848d;
  stroke-width: 2;
}

.picker-error {
  margin: 0;
  font-size: 12px;
  color: #cf4d3e;
}

.picker-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
  flex: 1 1 0;
  min-height: 0;
  padding-right: 6px;
  overflow-y: auto;
  align-content: start;
}
/* 棋盘卡片窄一些、多一列，卡片宽度正好贴合棋盘比例 */
.picker-grid--board {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.picker-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border: 1px solid #e3e5ea;
  border-radius: 14px;
  background: #fff;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s, transform 0.15s;
}
.picker-card:hover {
  border-color: #c7d4f5;
  box-shadow: 0 6px 18px rgba(31, 66, 145, 0.1);
}
.picker-card.on {
  border-color: #2f6fed;
  box-shadow: 0 0 0 2px rgba(47, 111, 237, 0.18);
}

.picker-card__art {
  display: block;
  width: 100%;
  height: 108px;
  overflow: hidden;
  border-radius: 10px;
  background: #eef0f3;
}

/* 棋盘卡片：整盘按 contain 放入，卡片留纵向空间，避免把棋盘裁成一条 */
.picker-card__art--board {
  height: auto;
  /* 与棋盘画布 672×744 同比例，做到整盘满宽、左右不留白 */
  aspect-ratio: 0.903;
}
/* 整盘卡片不留圆角，否则棋盘四角会被切掉；上传占位卡仍保留圆角 */
.picker-card__art--board:not(.picker-card__art--upload) {
  border-radius: 0;
}

.picker-card__art--upload {
  display: grid;
  place-items: center;
  background: #f6f7f9;
}
.picker-card__art--upload svg {
  width: 26px;
  height: 26px;
  fill: none;
  stroke: #98a0aa;
  stroke-width: 1.8;
}

.picker-card__name {
  font-size: 13px;
  font-weight: 600;
  color: #23272d;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.picker-card__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: #8b919a;
  white-space: nowrap;
  overflow: hidden;
}

.picker-card__desc {
  overflow: hidden;
  text-overflow: ellipsis;
}

.picker-card__tag {
  align-self: flex-start;
  padding: 2px 8px;
  border-radius: 999px;
  background: #eef1f6;
  font-size: 10px;
  color: #6d747d;
}

.picker-empty {
  padding: 40px 0;
  text-align: center;
  font-size: 13px;
  color: #98a0aa;
}
</style>
