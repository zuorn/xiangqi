import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { getCurrentWindow } from "@tauri-apps/api/window";

export type ThemeMode = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

const KEY = "ui.theme";
const MODES: ThemeMode[] = ["system", "light", "dark"];
const media = window.matchMedia("(prefers-color-scheme: dark)");

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

// 同步原生标题栏/窗口边框的主题；system 时交还给操作系统
function syncWindowTheme(mode: ThemeMode, resolved: ResolvedTheme) {
  if (!isTauri()) return;
  const target = mode === "system" ? null : resolved;
  void getCurrentWindow()
    .setTheme(target)
    .catch(() => {
      /* 权限未授予或窗口尚未就绪时忽略，不影响页面主题 */
    });
}

function readMode(): ThemeMode {
  const raw = localStorage.getItem(KEY);
  return MODES.includes(raw as ThemeMode) ? (raw as ThemeMode) : "light";
}

// 在创建应用前调用，避免首帧出现主题闪变；未保存过偏好时默认白色主题
export function applyStoredTheme() {
  const mode = readMode();
  const dark = mode === "dark" || (mode === "system" && media.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  syncWindowTheme(mode, dark ? "dark" : "light");
}

export const useThemeStore = defineStore("theme", () => {
  const mode = ref<ThemeMode>(readMode());
  const systemDark = ref(media.matches);

  const resolved = computed<ResolvedTheme>(() =>
    mode.value === "system" ? (systemDark.value ? "dark" : "light") : mode.value
  );

  const label = computed(() => {
    if (mode.value === "light") return "浅色";
    if (mode.value === "dark") return "深色";
    return resolved.value === "dark" ? "跟随系统·深" : "跟随系统·浅";
  });

  function apply() {
    document.documentElement.dataset.theme = resolved.value;
    syncWindowTheme(mode.value, resolved.value);
  }

  function setMode(next: ThemeMode) {
    mode.value = next;
    localStorage.setItem(KEY, next);
    apply();
  }

  // 跟随系统 → 浅色 → 深色 → 跟随系统
  function cycle() {
    setMode(
      mode.value === "system" ? "light" : mode.value === "light" ? "dark" : "system"
    );
  }

  function handleSystem(event: MediaQueryListEvent) {
    systemDark.value = event.matches;
  }

  function init() {
    media.addEventListener("change", handleSystem);
    apply();
  }

  function dispose() {
    media.removeEventListener("change", handleSystem);
  }

  watch(resolved, apply);

  return { mode, resolved, label, setMode, cycle, init, dispose };
});
