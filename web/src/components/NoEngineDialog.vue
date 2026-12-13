<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { open } from "@tauri-apps/plugin-dialog";
import { useEngineStore } from "../stores/engine";

/**
 * 没有引擎时的引导弹窗：未添加引擎时点「执红 / 执黑 / 分析 / 出着」弹出。
 * 弹窗里就能直接选引擎可执行文件添加；后端添加首个引擎后会自动选中，
 * 关掉弹窗这些按钮即可正常使用。
 */

const emit = defineEmits<{
  close: [];
  "open-settings": [];
}>();

const engine = useEngineStore();

const busy = ref(false);
const notice = ref("");
const addBtn = ref<HTMLButtonElement | null>(null);

// Windows 下按 exe 过滤；macOS / Linux 的引擎通常没有扩展名，不限类型
const isWindows = navigator.userAgent.includes("Windows");

async function addEngine() {
  if (busy.value) return;
  notice.value = "";
  try {
    const path = await open({
      multiple: false,
      directory: false,
      title: "选择引擎程序",
      filters: isWindows
        ? [{ name: "可执行文件", extensions: ["exe"] }]
        : undefined
    });
    if (typeof path !== "string" || !path) return;
    busy.value = true;
    const ok = await engine.add(path);
    if (!ok) {
      notice.value = engine.error || "添加引擎失败";
      return;
    }
    emit("close");
  } catch (e) {
    notice.value = String(e).replace(/^Error: /, "");
  } finally {
    busy.value = false;
  }
}

function cancel() {
  // 探测中不关闭：避免弹窗关了、引擎又在后台加进来的错位
  if (!busy.value) emit("close");
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    e.preventDefault();
    cancel();
  }
}

onMounted(() => {
  window.addEventListener("keydown", onKeydown);
  // 回车即「添加引擎」
  addBtn.value?.focus();
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <div class="noengine-mask" @click.self="cancel">
    <div class="noengine-card" role="dialog" aria-modal="true" aria-label="尚未添加引擎">
      <h3 class="noengine-title">尚未添加引擎</h3>
      <p class="noengine-line">
        执红 / 执黑、分析和出着都需要本地引擎。选择一个 UCI / UCCI
        引擎可执行文件（如 Pikafish），添加后会自动选中，即可开始使用。
      </p>
      <p v-if="notice" class="noengine-error">{{ notice }}</p>
      <footer class="noengine-actions">
        <button
          class="noengine-link"
          type="button"
          :disabled="busy"
          @click="emit('open-settings')"
        >
          引擎设置
        </button>
        <span class="noengine-spacer" />
        <button class="noengine-btn" type="button" :disabled="busy" @click="cancel">
          取消
        </button>
        <button
          ref="addBtn"
          class="noengine-btn primary"
          type="button"
          :disabled="busy"
          @click="addEngine"
        >
          {{ busy ? "正在探测…" : "添加引擎" }}
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.noengine-mask {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--overlay);
}

.noengine-card {
  width: 400px;
  max-width: calc(100vw - 32px);
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px;
  border-radius: 12px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  box-shadow: var(--modal-shadow);
}

.noengine-title {
  margin: 0;
  font-size: 16px;
  letter-spacing: 1px;
}

.noengine-line {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg-sunken);
  font-size: 13px;
  line-height: 1.7;
  color: var(--fg-dim);
}

.noengine-error {
  margin: 0;
  font-size: 12px;
  color: var(--danger);
}

.noengine-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.noengine-spacer {
  flex: 1;
}

.noengine-link {
  padding: 4px 2px;
  border: none;
  background: none;
  color: var(--fg-dim);
  font: inherit;
  font-size: 12px;
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;
}

.noengine-link:hover:not(:disabled) {
  color: var(--fg);
}

.noengine-btn {
  min-width: 96px;
  padding: 7px 14px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg-elevated);
  color: var(--fg);
  font-size: 13px;
  cursor: pointer;
}

.noengine-btn:hover:not(:disabled) {
  border-color: var(--accent);
}

.noengine-btn.primary {
  border-color: var(--accent);
  background: rgba(200, 64, 47, 0.22);
  font-weight: 600;
}

.noengine-btn:disabled,
.noengine-link:disabled {
  opacity: 0.5;
  cursor: default;
}

.noengine-btn:focus-visible,
.noengine-link:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
</style>