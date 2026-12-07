import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { check } from "@tauri-apps/plugin-updater";
import { inTauri } from "../services/ipc";

/** 更新清单与发布页都指向 GitHub Releases（tag 由 version-release 工作流生成） */
export const RELEASE_PAGE = "https://github.com/zuorn/xiangqi/releases/latest";

/** 旧版本把「稍后」的版本号写进 localStorage，导致之后每次启动都不再提示，启动时要清掉 */
const LEGACY_SKIP_KEY = "update.skipVersion";
/** 启动后延迟多久开始检查：等窗口和棋盘渲染完再弹，不拖慢启动 */
const STARTUP_DELAY = 5 * 1000;
/** 启动检查失败（GitHub 超时、被代理拦截等）后的重试间隔，最多再试两次 */
const RETRY_DELAYS = [15 * 1000, 45 * 1000];
/** 手动检查的最短间隔，避免频繁请求 GitHub */
const MIN_INTERVAL = 30 * 60 * 1000;

export type InstallFlavor = "installed" | "portable" | "unknown";

type PendingUpdate = Awaited<ReturnType<typeof check>>;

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

  /**
   * 查询 GitHub Releases。
   * 返回值表示「这次检查本身是否成功」，与有没有新版本无关；
   * 静默检查失败时把原因打到控制台，便于排查网络问题。
   */
  async function checkUpdate(silent = false): Promise<boolean> {
    // 已经在查或正在安装：不必再重试
    if (!inTauri() || checking.value || installing.value) return true;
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
      // 只要发现新版本就弹窗：启动自动检查与手动检查同一套规则，
      // 「稍后」只关闭本次弹窗，不再把版本号记进本地存储，下次启动照样会提示。
      if (found) {
        open.value = true;
      }
      return true;
    } catch (e) {
      const message = describeError(e);
      console.warn("[update] 检查失败：", e);
      if (!silent) error.value = message;
      return false;
    } finally {
      checking.value = false;
    }
  }

  /** 启动检查：失败时按 RETRY_DELAYS 重试，网络抖动时不至于整次启动都收不到提示 */
  function startupCheck(attempt = 0) {
    void checkUpdate(true).then((ok) => {
      if (ok || attempt >= RETRY_DELAYS.length) return;
      window.setTimeout(() => startupCheck(attempt + 1), RETRY_DELAYS[attempt]);
    });
  }

  /** 工具栏入口：有已知更新就直接看结果，否则顺手查一次 */
  function openPanel() {
    open.value = true;
    error.value = "";
    if (!available.value && Date.now() - lastChecked > MIN_INTERVAL) {
      void checkUpdate(false);
    }
  }

  function close() {
    open.value = false;
    error.value = "";
    // 「稍后」不记住版本：下次启动仍有新版本时会重新提示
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
      localStorage.removeItem(LEGACY_SKIP_KEY);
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
    // 旧版可能残留的「跳过版本」记录：清掉，让用户重新收到提示
    localStorage.removeItem(LEGACY_SKIP_KEY);
    // 开发环境下不自动检查，避免本地调试时反复弹窗；工具栏仍可手动检查
    if (import.meta.env.DEV) return;
    // 启动后延迟 5 秒检查：有新版本就弹框提示更新
    window.setTimeout(startupCheck, STARTUP_DELAY);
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
