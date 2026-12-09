<script setup lang="ts">
import { computed } from "vue";
import { open } from "@tauri-apps/plugin-dialog";
import { ipc, inTauri } from "../services/ipc";
import { useEditStore } from "../stores/edit";

/** side = 放在右侧面板里；dock = 放在棋盘下方的那一排 */
const props = defineProps<{ variant: "side" | "dock" }>();

/** 面板顶部的「取消 / 完成」交给 App.vue 落到棋局上，摆棋状态本身仍由 store 管 */
const emit = defineEmits<{ cancel: []; finish: [] }>();

const edit = useEditStore();

interface EditAction {
  id: string;
  label: string;
  title: string;
  icon: string[];
}

const BOARD_ACTIONS: EditAction[] = [
  {
    id: "initial",
    label: "初始局面",
    title: "恢复成开局局面",
    icon: ["M3.2 12a8.8 8.8 0 1 0 2.7-6.3", "M3.2 3.6v4.8h4.8"]
  },
  {
    id: "clear",
    label: "清空",
    title: "清空棋盘上的所有棋子",
    icon: ["M5 7h14", "M9 7V5.2h6v1.8", "M6.8 7l.9 12h8.6L17.2 7"]
  },
  {
    id: "turn",
    label: "切换先手",
    title: "只切换轮到哪一方走（红先 ⇄ 黑先），棋盘不动",
    icon: ["M7 8h9.5", "M14 5.5 16.5 8 14 10.5", "M17 16H7.5", "M10 13.5 7.5 16 10 18.5"]
  },
  {
    id: "recognize",
    label: "识图",
    title: "从棋盘照片识别局面并载入摆棋",
    icon: ["M4 5.5h16v13H4z", "M8 9.2a1.6 1.6 0 1 0 .1 0", "M4.8 16.6l4.4-4.5 3.1 3.1 3.9-3.9 3.2 3.2"]
  }
];

const VIEW_ACTIONS: EditAction[] = [
  {
    id: "rotate",
    label: "旋转棋盘",
    title: "整个局面旋转 180°",
    icon: ["M3.2 12a8.8 8.8 0 1 0 2.7-6.3", "M3.2 3.6v4.8h4.8", "M20.8 12a4.2 4.2 0 1 1-1.4-3.1"]
  },
  {
    id: "mirror",
    label: "左右翻转",
    title: "局面左右镜像",
    icon: ["M4.2 19.4h6.2V4.6z", "M13.6 4.6v14.8h6.2z"]
  }
];

/** 窄屏那排按钮的顺序：和参考站一致 */
const DOCK_ACTIONS = computed(() => {
  const pick = (id: string) =>
    [...BOARD_ACTIONS, ...VIEW_ACTIONS].find((a) => a.id === id)!;
  return ["initial", "clear", "rotate", "mirror", "turn", "recognize"].map(pick);
});

const tip = [
  "棋子盒里的子直接拖到棋盘上就行，点一下再点棋盘也可以",
  "棋盘上的子拖着就能换位置，点它也能拿起来再放",
  "右键点棋盘上的子可以直接拿走",
  "每类棋子枚数固定，摆满后盒子里的那颗变灰、点不动"
];

async function recognize() {
  if (!inTauri()) {
    edit.notice = "识图需要在桌面端使用";
    return;
  }
  try {
    const path = await open({
      multiple: false,
      directory: false,
      title: "选择棋盘图片",
      filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "bmp"] }]
    });
    if (typeof path !== "string" || !path) return;
    const result = await ipc.recognizeImage(path);
    edit.rows = result.rows.slice(0, 10).map((row) => row.padEnd(9, " ").slice(0, 9));
    edit.brush = null;
    edit.notice = result.valid
      ? "已识别图片局面，可继续微调"
      : "识别到的局面可能不合法（例如缺将帅），请检查后调整";
  } catch (e) {
    edit.notice = `识别失败：${String(e).replace(/^Error: /, "")}`;
  }
}

function run(id: string) {
  switch (id) {
    case "initial":
      edit.resetInitial();
      break;
    case "clear":
      edit.clearAll();
      break;
    case "turn":
      edit.toggleTurn();
      break;
    case "rotate":
      edit.rotate();
      break;
    case "mirror":
      edit.mirror();
      break;
    case "recognize":
      void recognize();
      break;
    default:
      break;
  }
}
</script>

<template>
  <div class="edit-panel" :class="`edit-panel--${props.variant}`">
    <template v-if="props.variant === 'side'">
      <!-- 右侧面板最上面：取消摆棋 / 完成摆棋 -->
      <header class="edit-head">
        <button class="edit-head-btn" type="button" @click="emit('cancel')">取消</button>
        <button
          class="edit-head-btn edit-head-btn--primary"
          type="button"
          title="把摆好的局面载入棋局"
          @click="emit('finish')"
        >
          完成
        </button>
      </header>

      <section class="edit-group">
        <h4 class="edit-group-title">局面</h4>
        <div class="edit-actions edit-actions--list">
          <button
            v-for="a in BOARD_ACTIONS"
            :key="a.id"
            type="button"
            class="edit-btn"
            :class="{ 'edit-btn--turn': a.id === 'turn' }"
            :title="a.title"
            @click="run(a.id)"
          >
            <svg class="edit-btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
              <path v-for="d in a.icon" :key="d" :d="d" />
            </svg>
            <span class="edit-btn-label">{{ a.label }}</span>
            <!-- 切换先手：把当前先手就写在按钮上 -->
            <span v-if="a.id === 'turn'" class="edit-btn-hint">
              当前：{{ edit.turn === "red" ? "红先" : "黑先" }}
            </span>
          </button>
        </div>
      </section>

      <section class="edit-group">
        <h4 class="edit-group-title">视角</h4>
        <div class="edit-actions edit-actions--list">
          <button
            v-for="a in VIEW_ACTIONS"
            :key="a.id"
            type="button"
            class="edit-btn"
            :title="a.title"
            @click="run(a.id)"
          >
            <svg class="edit-btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
              <path v-for="d in a.icon" :key="d" :d="d" />
            </svg>
            <span class="edit-btn-label">{{ a.label }}</span>
          </button>
        </div>
      </section>

      <section class="edit-tip-card">
        <h4 class="edit-tip-title">
          <span class="tip-bulb" aria-hidden="true">💡</span>
          怎么摆
        </h4>
        <ul class="edit-tip-list">
          <li v-for="t in tip" :key="t">{{ t }}</li>
        </ul>
      </section>
    </template>

    <template v-else>
      <p class="edit-dock-tip">
        <span class="tip-bulb" aria-hidden="true">💡</span>
        <strong>怎么摆：</strong>{{ tip.join("；") }}
      </p>
      <div class="edit-actions edit-actions--row">
        <button
          v-for="a in DOCK_ACTIONS"
          :key="a.id"
          type="button"
          class="edit-btn edit-btn--stack"
          :title="a.title"
          @click="run(a.id)"
        >
          <svg class="edit-btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path v-for="d in a.icon" :key="d" :d="d" />
          </svg>
          <span class="edit-btn-label">{{ a.label }}</span>
        </button>
      </div>
    </template>

    <p v-if="edit.notice" class="edit-notice">{{ edit.notice }}</p>
  </div>
</template>

<style scoped>
.edit-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.edit-group {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.edit-group-title {
  margin: 0;
  padding: 0 2px;
  font-size: 13px;
  font-weight: 600;
  color: var(--fg-dim);
  letter-spacing: 0.4px;
}

.edit-actions--list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 0;
  border: 0;
  background: none;
}

.edit-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 9px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: none;
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  white-space: nowrap;
  min-width: 0;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.edit-btn:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}

.edit-btn:active {
  transform: translateY(1px);
}

.edit-btn:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.edit-btn-icon {
  width: 17px;
  height: 17px;
  flex: none;
  color: var(--fg-dim);
}

.edit-btn:hover .edit-btn-icon {
  color: var(--accent);
}

.edit-btn-label {
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 右侧面板：每个功能一行一张白卡，图标在左、文字在右；
     「怎么摆」靠面板底部，中间留白，和参考站一致 */
.edit-panel--side {
  flex: 1 1 auto;
  min-height: 0;
  padding: 2px 0 0;
  max-width: 400px;
  gap: 20px;
}

.edit-panel--side .edit-group {
  gap: 9px;
}

/* 顶部动作条：与下方功能按钮同一套尺寸（高度、字号、圆角、描边、阴影一致），
   两个按钮各占一半、铺满面板宽度 */
.edit-head {
  display: flex;
  gap: 8px;
}

.edit-head-btn {
  flex: 1 1 0;
  min-width: 0;
  padding: 13px 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-panel);
  color: var(--fg);
  font: inherit;
  font-size: 15px;
  cursor: pointer;
  box-shadow: 0 1px 2px rgba(20, 12, 2, 0.06);
  transition: background 0.14s ease, border-color 0.14s ease;
}

.edit-head-btn:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}

.edit-head-btn:active {
  transform: translateY(1px);
}

.edit-head-btn--primary {
  border-color: var(--accent);
  background: rgba(200, 64, 47, 0.2);
  font-weight: 600;
}

.edit-head-btn--primary:hover {
  background: rgba(200, 64, 47, 0.3);
}

.edit-panel--side .edit-btn {
  padding: 13px 14px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--bg-panel);
  font-size: 15px;
  gap: 12px;
  box-shadow: 0 1px 2px rgba(20, 12, 2, 0.06);
}

.edit-panel--side .edit-btn:hover {
  border-color: var(--border-strong);
  background: var(--bg-hover);
}

.edit-panel--side .edit-btn-icon {
  width: 20px;
  height: 20px;
}

/* 切换先手右侧的「当前：红先 / 黑先」，点一下就是换先手 */
.edit-btn-hint {
  margin-left: auto;
  padding-left: 8px;
  font-size: 12px;
  font-weight: 400;
  color: var(--fg-dim);
  flex: none;
}

.edit-panel--side .edit-tip-card {
  margin-top: auto;
  padding: 12px 14px;
  border: 0;
  border-radius: 10px;
  background: var(--bg-hover);
}

.edit-panel--side .edit-tip-title {
  margin-bottom: 8px;
  font-size: 13px;
  gap: 6px;
}

.edit-panel--side .edit-tip-list {
  padding-left: 16px;
  gap: 4px;
  font-size: 12.5px;
  line-height: 1.6;
}

/* 棋盘下方：一排等宽按钮，图标在上文字在下 */
.edit-panel--dock {
  gap: 6px;
}

.edit-actions--row {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 6px;
}

.edit-btn--stack {
  flex-direction: column;
  gap: 4px;
  padding: 7px 4px 6px;
  border: 1px solid var(--border);
  background: var(--bg-panel);
  font-size: 12px;
}

.edit-btn--stack .edit-btn-icon {
  width: 18px;
  height: 18px;
}

.edit-tip-card {
  padding: 9px 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg-panel);
}

.edit-tip-title {
  margin: 0 0 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--fg);
  display: flex;
  align-items: center;
  gap: 5px;
}

.tip-bulb {
  font-size: 12px;
  line-height: 1;
}

.edit-tip-list {
  margin: 0;
  padding-left: 15px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--fg-dim);
}

.edit-dock-tip {
  margin: 0;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg-panel);
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--fg-dim);
}

.edit-dock-tip strong {
  color: var(--fg);
  font-weight: 600;
}

.edit-notice {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--danger);
}
</style>
