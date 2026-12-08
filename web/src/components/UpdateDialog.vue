<script setup lang="ts">
import { computed } from "vue";
import { useUpdateStore } from "../stores/update";

const emit = defineEmits<{ close: [] }>();

const update = useUpdateStore();

const title = computed(() => {
  if (update.installing) return "正在安装更新";
  if (update.available) return `发现新版本 v${update.available.version}`;
  return "检查更新";
});

const notes = computed(() => (update.available?.notes ?? "").trim());

const dateLabel = computed(() => {
  const raw = update.available?.date;
  if (!raw) return "";
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? raw : date.toLocaleDateString();
});

const progressText = computed(() => {
  if (update.installing && update.percent == null) {
    return `已下载 ${formatSize(update.received)}`;
  }
  if (update.percent != null) {
    const pct = `${update.percent}%`;
    return update.total > 0
      ? `${pct} · ${formatSize(update.received)} / ${formatSize(update.total)}`
      : pct;
  }
  return "准备下载…";
});

function formatSize(bytes: number): string {
  if (!bytes) return "0 MB";
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function install() {
  void update.install();
}
</script>

<template>
  <div class="modal-mask" @click.self="!update.installing && emit('close')">
    <div class="modal-card">
      <header class="modal-head">
        <h3 class="modal-title">{{ title }}</h3>
        <button
          class="close"
          type="button"
          title="关闭"
          :disabled="update.installing"
          @click="emit('close')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </header>

      <div class="update-body">
        <p class="update-line">
          当前版本 <strong>{{ update.version || "—" }}</strong>
          <span class="chip">{{ update.flavorLabel }}</span>
        </p>

        <p v-if="update.checking" class="update-line hint">正在向 GitHub 查询最新版本…</p>
        <p v-else-if="update.checked && !update.available" class="update-line hint">
          已经是最新版本。
        </p>

        <template v-if="update.available">
          <p class="update-line">
            新版本 <strong>v{{ update.available.version }}</strong>
            <span v-if="dateLabel" class="hint">{{ dateLabel }}</span>
          </p>
          <pre v-if="notes" class="notes">{{ notes }}</pre>
        </template>

        <div v-if="update.installing" class="progress">
          <div class="bar">
            <i :style="{ width: `${update.percent ?? 8}%` }"></i>
          </div>
          <span class="progress-text">{{ progressText }}</span>
        </div>

        <p v-if="update.flavor === 'portable' && update.available" class="update-line warn">
          便携版无法自动覆盖：请从发布页下载新的便携包，解压后替换当前目录。
        </p>

        <p v-if="update.error" class="update-line error">{{ update.error }}</p>
      </div>

      <div class="modal-actions">
        <button class="mini" type="button" :disabled="update.installing" @click="update.openReleasePage()">
          打开发布页
        </button>
        <button
          class="mini"
          type="button"
          :disabled="update.installing"
          @click="emit('close')"
        >
          {{ update.available ? "稍后" : "关闭" }}
        </button>
        <button
          v-if="update.available && update.canAutoInstall"
          class="mini primary"
          type="button"
          :disabled="update.installing"
          @click="install"
        >
          {{ update.installing ? "安装中…" : "立即更新" }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 1400;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--overlay);
}

.modal-card {
  width: 420px;
  max-height: 70vh;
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

.modal-head .close {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fg-dim);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}

.modal-head .close:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--fg);
}

.modal-head .close:disabled {
  opacity: 0.45;
  cursor: default;
}

.modal-head .close svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.modal-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 1px;
}

.update-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  overflow-y: auto;
}

.update-line {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 12px;
  color: var(--fg);
  flex-wrap: wrap;
}

.update-line strong {
  color: var(--fg-strong);
  font-weight: 600;
}

.update-line.hint,
.update-line .hint {
  color: var(--fg-dim);
}

.update-line.warn {
  color: var(--warn);
}

.update-line.error {
  color: var(--danger-soft);
  white-space: pre-wrap;
}

.chip {
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--fg-dim);
  font-size: 11px;
}

.notes {
  margin: 0;
  max-height: 220px;
  overflow-y: auto;
  padding: 8px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg-sunken);
  color: var(--fg-dim);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
}

.progress {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bar {
  height: 6px;
  border-radius: 3px;
  background: var(--bg-sunken);
  border: 1px solid var(--border);
  overflow: hidden;
}

.bar i {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 0.2s ease;
}

.progress-text {
  font-size: 11px;
  color: var(--fg-dim);
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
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

.mini:disabled {
  opacity: 0.45;
  cursor: default;
}
</style>
