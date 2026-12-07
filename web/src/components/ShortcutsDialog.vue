<script setup lang="ts">
import { onBeforeUnmount, onMounted } from "vue";
import { useSettingsStore } from "../stores/settings";
import {
  SHORTCUT_DEFS,
  SHORTCUT_GROUPS,
  comboLabel,
  type ShortcutDef
} from "../services/shortcuts";

/**
 * 快捷键一览弹窗：按「?」在页面中央弹出，只做展示。
 * 底部右侧的「修改快捷键」跳到设置页的「键盘快捷键」分组。
 */
const emit = defineEmits<{ close: []; edit: [] }>();

const prefs = useSettingsStore();

const groups = SHORTCUT_GROUPS.map((g) => ({
  id: g.id,
  title: g.title,
  items: SHORTCUT_DEFS.filter((d) => d.group === g.id)
}));

/** 组合键按当前绑定渲染，改过键位后这里也跟着变 */
function keysOf(def: ShortcutDef): string[] {
  return comboLabel(prefs.shortcuts.bindings[def.id] ?? def.combo);
}

function onKeydown(e: KeyboardEvent) {
  // Esc 关闭；再按一次 ? 也收起来，和打开时的手感一致
  if (e.key === "Escape" || e.key === "?") {
    e.preventDefault();
    e.stopPropagation();
    emit("close");
  }
}

onMounted(() => window.addEventListener("keydown", onKeydown, true));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeydown, true));
</script>

<template>
  <Teleport to="body">
    <div class="keys-mask" @mousedown.self="emit('close')">
      <div class="keys-card" role="dialog" aria-modal="true" aria-labelledby="keys-title">
        <header class="keys-head">
          <div>
            <h3 id="keys-title" class="keys-title">快捷键一览</h3>
            <p class="keys-sub">在对弈与分析页面直接按键操作，再来一次「?」或 Esc 关闭</p>
          </div>
          <button class="keys-close" type="button" title="关闭" @click="emit('close')">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </header>

        <div class="keys-body">
          <section v-for="group in groups" :key="group.id" class="keys-group">
            <h4 class="keys-group-title">{{ group.title }}</h4>
            <div v-for="def in group.items" :key="def.id" class="keys-row">
              <span class="keys-label">{{ def.label }}</span>
              <span class="keys-combo">
                <span v-for="key in keysOf(def)" :key="key" class="key-chip">{{ key }}</span>
              </span>
            </div>
          </section>
        </div>

        <footer class="keys-foot">
          <span class="keys-hint">键位只在页面里生效，输入框聚焦时不会触发</span>
          <button class="keys-edit" type="button" @click="emit('edit')">修改快捷键</button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.keys-mask {
  position: fixed;
  inset: 0;
  z-index: 1400;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32px;
  background: var(--overlay);
  -webkit-backdrop-filter: blur(3px);
  backdrop-filter: blur(3px);
}

.keys-card {
  display: flex;
  flex-direction: column;
  width: min(760px, calc(100vw - 64px));
  max-height: min(78vh, 720px);
  overflow: hidden;
  border-radius: 16px;
  border: 1px solid var(--border);
  background: var(--bg-panel);
  box-shadow: var(--modal-shadow);
}

.keys-head {
  flex: none;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 20px 12px;
}

.keys-title {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
}

.keys-sub {
  margin: 5px 0 0;
  font-size: 12px;
  color: var(--fg-dim);
  line-height: 1.5;
}

.keys-close {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: none;
  color: var(--fg-dim);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}

.keys-close:hover {
  background: var(--bg-hover);
  color: var(--fg);
}

.keys-close svg {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.keys-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 2px 20px 10px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px 30px;
  align-content: start;
}

.keys-group {
  padding: 8px 0 0;
}

.keys-group-title {
  margin: 0 0 2px;
  font-size: 12px;
  font-weight: 600;
  color: var(--fg-dim);
  letter-spacing: 0.5px;
}

.keys-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 9px 0;
  border-bottom: 1px solid var(--divider);
}

.keys-row:last-child {
  border-bottom: none;
}

.keys-label {
  font-size: 13px;
}

.keys-combo {
  flex: none;
  display: inline-flex;
  gap: 4px;
}

.key-chip {
  min-width: 26px;
  height: 24px;
  padding: 0 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-sunken);
  color: var(--fg-dim);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.keys-foot {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 20px;
  border-top: 1px solid var(--divider);
}

.keys-hint {
  font-size: 11px;
  color: var(--fg-dim);
}

.keys-edit {
  flex: none;
  height: 32px;
  padding: 0 14px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--link-fg);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.keys-edit:hover {
  border-color: var(--link-fg);
  background: var(--bg-hover);
}

@media (max-width: 640px) {
  .keys-body {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
