import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { check } from "@tauri-apps/plugin-updater";
import { inTauri } from "../services/ipc";

/** 更新清单与发布页都指向 GitHub Releases（tag 由 version-release 工作流生成） */
export const RELEASE_PAGE = "https://github.com/zuorn/xiangqi/releases/latest";

/** 「稍后」记住跳过的版本，静默检查时不再反复弹窗 */
const SKIP_KEY = "update.skipVersion";
/** 静默检查最短间隔，避免频繁请求 GitHub */
const MIN_INTERVAL = 30 * 60 * 1000;

export type InstallFlavor = "installed" | "portable" | "unknown";

type PendingUpdate = Awaited<ReturnType<typeof check>>;

function readSkip(): string {
  return localStorage.getItem(SKIP_KEY) ?? "";
}

function describeError(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  if (/timed? ?out|network|dns|connect|proxy|request/i.test(text)) {
    return "检查更新失败：网络不可用或被代理拦截，稍后再试。";
  }
  return `检查更新失败：${text}`;
}

export const useUpdateStore = defineStore("update", () => {
  const version = ref("");
  const flavor = ref<InstallFlavor>("unknown");
  const open = ref(false);
  const checking = ref(false);
  const installing = ref(false);
  const error = ref("");
  const checked = ref(false);
  const available = ref<{ version: string; notes: string; date: string | null } | null>(null);
  /** 下载进度：0-100，未知总大小时为 null */
  const percent = ref<number | null>(null);
  const received = ref(0);
  const total = ref(0);

  let pending: PendingUpdate = null;
  let lastChecked = 0;
  let initialized = false;
  /** 这次弹窗是否由启动时的静默检查触发：只有这种「主动打扰」才记住用户点的「稍后」 */
  let autoPrompted = false;

  const hasUpdate = computed(() => available.value != null);
  const flavorLabel = computed(() =>
    flavor.value === "installed" ? "安装版" : flavor.value === "portable" ? "便携版" : "未知安装形态"
  );
  const canAutoInstall = computed(() => flavor.value !== "portable");

  function setPending(next: PendingUpdate) {
    pending = next;
    available.value = next
      ? { version: next.version, notes: next.body ?? "", date: next.date ?? null }
      : null;
  }

  async function checkUpdate(silent = false) {
    if (!inTauri() || checking.value || installing.value) return;
    if (!silent) {
      open.value = true;
      error.value = "";
    }
    checking.value = true;
    try {
      const found = await check();
      lastChecked = Date.now();
      checked.value = true;
      setPending(found);
      // 静默检查：只有发现新版本且没被「稍后」忽略过才弹窗
      if (found && (!silent || found.version !== readSkip())) {
        autoPrompted = silent;
        open.value = true;
      }
    } catch (e) {
      if (!silent) error.value = describeError(e);
    } finally {
      checking.value = false;
    }
  }

  /** 工具栏入口：有已知更新就直接看结果，否则顺手查一次 */
  function openPanel() {
    autoPrompted = false;
    open.value = true;
    error.value = "";
    if (!available.value && Date.now() - lastChecked > MIN_INTERVAL) {
      void checkUpdate(false);
    }
  }

  function close() {
    open.value = false;
    error.value = "";
    // 启动时自动弹出的更新提示点了「稍后」→ 本次启动内不再提示这个版本
    if (autoPrompted && available.value && !installing.value) {
      localStorage.setItem(SKIP_KEY, available.value.version);
    }
    autoPrompted = false;
  }

  async function install() {
    if (!pending || installing.value) return;
    error.value = "";
    installing.value = true;
    percent.value = 0;
    received.value = 0;
    total.value = 0;
    try {
      await pending.downloadAndInstall((event) => {
        switch (event.event) {
          case "Started":
            total.value = event.data.contentLength ?? 0;
            break;
          case "Progress":
            received.value += event.data.chunkLength;
            percent.value =
              total.value > 0
                ? Math.min(99, Math.round((received.value / total.value) * 100))
                : null;
            break;
          case "Finished":
            percent.value = 100;
            break;
        }
      });
      // Windows 上安装器一启动，updater 就会结束当前进程，装完由安装器自动拉起新版本；
      // 走到这里说明是非 Windows 平台或安装流程异常返回。
      installing.value = false;
      localStorage.removeItem(SKIP_KEY);
      if (!error.value) {
        error.value = "更新已安装，请手动重启 RCHESS 以完成切换。";
      }
    } catch (e) {
      installing.value = false;
      error.value = `安装更新失败：${String((e as Error)?.message ?? e)}`;
    }
  }

  async function openReleasePage() {
    try {
      await invoke("open_external", { url: RELEASE_PAGE });
    } catch (e) {
      error.value = `打开浏览器失败：${String(e)}`;
    }
  }

  async function init() {
    if (initialized) return;
    initialized = true;
    if (!inTauri()) return;
    try {
      version.value = await getVersion();
    } catch {
      /* 版本拿不到不影响使用 */
    }
    try {
      flavor.value = (await invoke<string>("updater_flavor")) as InstallFlavor;
    } catch {
      flavor.value = "unknown";
    }
    // 开发环境下不自动检查，避免本地调试时反复弹窗；工具栏仍可手动检查
    if (import.meta.env.DEV) return;
    window.setTimeout(() => void checkUpdate(true), 4000);
  }

  return {
    version,
    flavor,
    flavorLabel,
    open,
    checking,
    installing,
    checked,
    error,
    available,
    hasUpdate,
    canAutoInstall,
    percent,
    received,
    total,
    init,
    checkUpdate,
    openPanel,
    openReleasePage,
    install,
    close
  };
});
