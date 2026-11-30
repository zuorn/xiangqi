<script setup lang="ts">
import { ref } from "vue";
import { useLinkStore } from "../stores/link";

const emit = defineEmits<{ close: [] }>();

const link = useLinkStore();
const draft = ref({ ...link.settings });

function close() {
  emit("close");
}

function clamp(value: number, min: number): number {
  return Number.isFinite(value) ? Math.max(min, Math.round(value)) : min;
}

function apply() {
  link.saveSettings({
    scanTime: clamp(draft.value.scanTime, 1),
    clickDelay: clamp(draft.value.clickDelay, 0),
    moveDelay: clamp(draft.value.moveDelay, 0),
    animation: draft.value.animation,
    animationDelay: clamp(draft.value.animationDelay, 0),
    mixed: draft.value.mixed
  });
  close();
}
</script>

<template>
  <div class="modal-mask" @click.self="close">
    <div class="modal-card">
      <header class="modal-head">
        <h3 class="modal-title">连线设置</h3>
        <button class="mini" type="button" @click="close">关闭</button>
      </header>
      <div class="link-settings">
        <div class="setting-row">
          <label class="setting">
            扫描间隔(ms)
            <input
              type="number"
              min="1"
              max="60000"
              v-model.number="draft.scanTime"
            />
          </label>
          <label class="setting">
            点击延迟(ms)
            <input
              type="number"
              min="0"
              max="60000"
              v-model.number="draft.clickDelay"
            />
          </label>
        </div>
        <div class="setting-row">
          <label class="setting">
            走子间隔(ms)
            <input
              type="number"
              min="0"
              max="60000"
              v-model.number="draft.moveDelay"
            />
          </label>
          <label class="setting">
            确认间隔(ms)
            <input
              type="number"
              min="0"
              max="60000"
              :disabled="!draft.animation"
              v-model.number="draft.animationDelay"
            />
          </label>
        </div>
        <div class="setting-row">
          <label class="setting check">
            <input type="checkbox" v-model="draft.animation" />
            动画确认
          </label>
          <label class="setting check">
            <input type="checkbox" v-model="draft.mixed" />
            混合识别
          </label>
        </div>
        <p class="panel-hint">
          连线模式在顶部工具栏切换；点“连线”后再点击目标窗口；连接期间请勿移动或缩放目标窗口。
        </p>
      </div>
      <div class="modal-actions">
        <button class="mini" type="button" @click="close">取消</button>
        <button class="mini primary" type="button" @click="apply">确定</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--overlay);
}

.modal-card {
  width: 360px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border-radius: 10px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  box-shadow: var(--modal-shadow);
}

.modal-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.modal-head .mini {
  margin-left: auto;
}

.modal-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 1px;
}

.mini {
  padding: 3px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-elevated);
  color: var(--fg);
  font-size: 12px;
  cursor: pointer;
}

.mini.primary {
  border-color: var(--accent);
  background: rgba(200, 64, 47, 0.2);
}

.link-settings {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.setting-row {
  display: flex;
  gap: 10px;
  align-items: center;
}

.setting {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--fg-dim);
}

.setting.check {
  cursor: pointer;
}

.setting.check input {
  accent-color: var(--accent);
}

.setting select,
.setting input[type="number"] {
  padding: 2px 4px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--bg-sunken);
  color: var(--fg);
  font-size: 12px;
}

.setting input[type="number"] {
  width: 66px;
}

.setting input:disabled {
  opacity: 0.45;
}

.panel-hint {
  margin: 0;
  font-size: 12px;
  color: var(--fg-dim);
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
