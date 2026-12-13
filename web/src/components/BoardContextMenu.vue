<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { manualIpc, importErrorMessage } from "../services/manual";
import { copyText, readClipboardText } from "../services/clipboard";
import { useGameStore } from "../stores/game";
import { useManualStore } from "../stores/manual";

const props = defineProps<{
  /** 菜单屏幕坐标；传入才显示 */
  x?: number;
  y?: number;
}>();

const emit = defineEmits<{
  close: [];
  save: [];
  import: [];
  export: [];
}>();

const game = useGameStore();
const manual = useManualStore();

const busy = ref(false);
const notice = ref("");

const canAct = computed(() => game.ready && !manual.open && !manual.saving);

const menuStyle = computed(() => {
  if (props.x == null || props.y == null) return {};
  const width = 196;
  const height = 260;
  const left = Math.min(props.x, window.innerWidth - width - 12);
  const top = Math.min(props.y, window.innerHeight - height - 12);
  return { left: `${Math.max(8, left)}px`, top: `${Math.max(8, top)}px` };
});

function flash(text: string) {
  notice.value = text;
  window.setTimeout(() => {
    notice.value = "";
  }, 1500);
}

/** 复制当前局面 FEN：优先取后端回放到当前步后的标准 FEN，回退到本地局面 */
async function copyFen() {
  let fen = game.fen;
  try {
    const data = await manualIpc.export(game.startFen, game.history);
    if (data.currentFen) fen = data.currentFen;
  } catch {
    // 后端不可用时沿用本地局面 FEN
  }
  if (!fen) {
    flash("当前局面无效");
    return;
  }
  // 中国象棋 FEN 只需局面与行棋方；去掉后端/本地可能附带的 " - - 0 1"。
  fen = fen.trim().split(/\s+/).slice(0, 2).join(" ");
  const ok = await copyText(fen);
  emit("close");
  void ok;
}

/** 从剪贴板粘贴：读系统剪贴板文本，按 FEN / 棋谱导入，行为与「导入」弹窗一致。
    失败时菜单留在原地显示原因，成功才关闭。 */
async function pasteFen() {
  if (busy.value) return;
  busy.value = true;
  try {
    const clip = (await readClipboardText()).trim();
    if (!clip) {
      flash("剪贴板为空或读取失败");
      return;
    }
    const result = await manualIpc.importText(clip);
    await manual.close();
    await game.importGame(result.fen, result.moves);
    if (game.error) {
      flash(game.error);
      return;
    }
    if (result.name) manual.name = result.name;
    emit("close");
  } catch (e) {
    flash(importErrorMessage(e));
  } finally {
    busy.value = false;
  }
}

async function saveManual() {
  if (!canAct.value) return;
  busy.value = true;
  emit("close");
  try {
    await manual.saveToDialog("对局.pgn");
  } finally {
    busy.value = false;
  }
}

/** 导出：打开保存 / 分享弹窗，复用其中的图片、动图与棋谱格式导出 */
function openExport() {
  emit("close");
  emit("export");
}

const menuEl = ref<HTMLElement | null>(null);

/** 事件目标是否落在菜单内部：点菜单自身（含禁用项）不应关闭 */
function insideMenu(target: EventTarget | null): boolean {
  return menuEl.value != null && target instanceof Node && menuEl.value.contains(target);
}

/** 在菜单外按下任意鼠标键（左键/右键）都关闭；
    再次右键棋盘时由棋盘随后在新位置重新弹出菜单 */
function onDocPointerDown(e: PointerEvent) {
  if (!insideMenu(e.target)) emit("close");
}

/** 键盘触发的右键（Shift+F10 / 菜单键）没有 pointerdown，这里兜底 */
function onDocContextMenu(e: MouseEvent) {
  if (!insideMenu(e.target)) emit("close");
}

function onDocKey(e: KeyboardEvent) {
  if (e.key === "Escape") emit("close");
}

// 组件由 v-if 挂载，挂载时 x 已有值且不再变化：监听必须在 onMounted 注册。
// 之前放在 watch(props.x) 里，初次挂载不触发，监听从未装上，菜单点外面关不掉。
onMounted(() => {
  document.addEventListener("pointerdown", onDocPointerDown, true);
  document.addEventListener("contextmenu", onDocContextMenu, true);
  document.addEventListener("keydown", onDocKey);
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocPointerDown, true);
  document.removeEventListener("contextmenu", onDocContextMenu, true);
  document.removeEventListener("keydown", onDocKey);
});

interface MenuItem {
  key: string;
  label: string;
  icon: string;
  action: () => void;
  disabled?: boolean;
}

const groups = computed<MenuItem[][]>(() => [
  [
    { key: "copy", label: "复制局面（FEN）", icon: "copy", action: copyFen },
    { key: "paste", label: "从剪贴板粘贴", icon: "paste", action: pasteFen }
  ],
  [
    { key: "save", label: "保存棋谱", icon: "save", action: saveManual, disabled: !canAct.value },
    { key: "import", label: "导入", icon: "import", action: () => { emit("close"); emit("import"); } },
    { key: "export", label: "导出", icon: "export", action: openExport, disabled: !canAct.value }
  ]
]);
</script>

<template>
  <div
    v-if="x != null && y != null"
    ref="menuEl"
    class="ctx-menu"
    :style="menuStyle"
    role="menu"
    @contextmenu.prevent
  >
    <div
      v-for="(group, gi) in groups"
      :key="gi"
      class="ctx-group"
      :class="{ divided: gi > 0 }"
    >
      <button
        v-for="item in group"
        :key="item.key"
        type="button"
        class="ctx-item"
        :disabled="item.disabled || busy"
        @click="item.action"
      >
        <span class="ctx-icon">
          <svg v-if="item.icon === 'copy'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
            <rect x="9" y="9" width="11" height="11" rx="2" />
            <path d="M5 15V6a2 2 0 0 1 2-2h9" />
          </svg>
          <svg v-else-if="item.icon === 'paste'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
            <rect x="4" y="4" width="16" height="17" rx="2" />
            <path d="M9 4V2.5h6V4" />
            <path d="M8.5 10h7" />
          </svg>
          <svg v-else-if="item.icon === 'save'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
            <path d="M5 3h11l3 3v15H5z" />
            <path d="M8 3v5h7V3" />
            <rect x="8" y="14" width="8" height="6" />
          </svg>
          <svg v-else-if="item.icon === 'import'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
            <rect x="5" y="4" width="14" height="16" rx="1.5" />
            <path d="M9 4V3.2a3 3 0 0 1 6 0V4" />
            <path d="M8.5 12h7M8.5 16h7" />
          </svg>
          <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
            <path d="M12 3v12m0 0 4-4m-4 4-4-4" />
            <path d="M4 19h16" />
          </svg>
        </span>
        <span class="ctx-label">{{ item.label }}</span>
      </button>
    </div>
    <p v-if="notice" class="ctx-notice" :title="notice">{{ notice }}</p>
  </div>
</template>

<style scoped>
.ctx-menu {
  position: fixed;
  z-index: 1500;
  min-width: 188px;
  padding: 6px;
  border-radius: 12px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  box-shadow: var(--modal-shadow);
}

.ctx-group {
  display: flex;
  flex-direction: column;
}

.ctx-group.divided {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
}

.ctx-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 9px 10px;
  border: none;
  border-radius: 8px;
  background: none;
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.ctx-item:hover:not(:disabled) {
  background: var(--bg-hover);
}

.ctx-item:disabled {
  opacity: 0.45;
  cursor: default;
}

.ctx-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  color: var(--fg-dim);
}

.ctx-icon svg {
  width: 17px;
  height: 17px;
}

.ctx-label {
  flex: 1;
}

.ctx-notice {
  margin: 6px 4px 2px;
  font-size: 11px;
  color: var(--fg-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
