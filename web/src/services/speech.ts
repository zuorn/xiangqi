/**
 * 着法朗读（Web Speech / 系统 TTS）。
 *
 * 与音效（sound.ts，AudioContext 播 wav）相互独立：这里只负责把中文记谱念出来。
 * 实现口径对齐皮卡鱼在线：
 *  - 同一时刻只排一条朗读，新着法进来先取消上一条，避免叠音、串音；
 *  - 语音列表异步加载，监听 voiceschanged 并轮询兜底；
 *  - 每条话带超时兜底，到点未 start / 未 end 主动 cancel，释放卡死的语音引擎；
 *  - 页面隐藏 / 关闭时停止朗读。
 *
 * 纯浏览器环境（无 Tauri 后端）也能跑：记谱文案退回直接读记谱串。
 */

/** 朗读结果：spoken 表示真正念完；cancelled / reason 说明被打断或失败原因。 */
export interface SpeakResult {
  spoken: boolean;
  cancelled?: boolean;
  reason?: string;
}

export interface SpeakOptions {
  /** 语音语言，默认跟随界面 zh-CN */
  lang?: string;
  /** 选中音色的 voiceURI；空串表示用系统默认音色 */
  voiceUri?: string;
  /** 语速 0.5–2，默认 1 */
  rate?: number;
  /** 仅使用本机离线音色（跳过标记为需联网的音色） */
  offlineOnly?: boolean;
  /** 等待语音引擎开口的超时（毫秒），0 表示不校验 */
  startTimeoutMs?: number;
}

const DEFAULT_LANG = "zh-CN";
/** 轮询语音列表间隔 */
const VOICE_POLL_MS = 200;
/** 等待语音列表出现目标语言的上限 */
const VOICE_WAIT_MS = 4000;
/** 普通单条朗读总超时上限 */
const MAX_SPEAK_MS = 45_000;
/** 单条朗读总超时下限 */
const MIN_SPEAK_MS = 15_000;
/** 每条话开口等待的兜底（皮卡鱼口径：3s + 文本 * 220 / 语速） */
const START_GRACE_MS = 3_000;

type SpeechLike = SpeechSynthesis | null;

function synth(): SpeechLike {
  if (typeof window === "undefined") return null;
  return window.speechSynthesis ?? null;
}

/** 当前环境是否具备 Web Speech 朗读能力。 */
export function speechSupported(): boolean {
  const s = synth();
  return (
    !!s &&
    typeof s.getVoices === "function" &&
    typeof s.speak === "function" &&
    typeof SpeechSynthesisUtterance === "function"
  );
}

/** 归一化语言码：en / vi / zh 分组，下划线转连字符。 */
function normalizeLang(lang: string): string {
  const t = (lang || DEFAULT_LANG).toLowerCase().replace(/_/g, "-");
  if (t === "en" || t.startsWith("en-")) return "en";
  if (t === "vi" || t.startsWith("vi-")) return "vi";
  if (t === "zh" || t.startsWith("zh-")) return /hant|tw|hk|mo/.test(t) ? "zh-TW" : "zh-CN";
  return t;
}

function listVoices(): SpeechSynthesisVoice[] {
  const s = synth();
  if (!s) return [];
  try {
    return Array.from(s.getVoices() || []);
  } catch {
    return [];
  }
}

function matchesLang(voice: SpeechSynthesisVoice, lang?: string): boolean {
  if (!lang) return true;
  return normalizeLang(voice.lang) === normalizeLang(lang);
}

/** 从音色列表里挑出符合语言、可选离线优先的音色。 */
function pickVoice(
  voices: SpeechSynthesisVoice[],
  opts: SpeakOptions
): SpeechSynthesisVoice | null {
  const lang = opts.lang || DEFAULT_LANG;
  const offline = opts.offlineOnly !== false;
  const same = voices.filter((v) => matchesLang(v, lang));
  if (same.length === 0) return null;

  // 指定了音色 URI：优先精确匹配，匹配不到退回同语言第一个。
  if (opts.voiceUri) {
    const exact =
      same.find((v) => v.voiceURI === opts.voiceUri) ||
      same.find((v) => v.name === opts.voiceUri);
    if (exact) return exact;
  }

  // 离线优先：本机音色排前面；需联网音色放后面。
  const local = same.filter((v) => v.localService);
  const net = same.filter((v) => !v.localService);
  return (local[0] ?? (!offline ? net[0] : undefined) ?? same[0]) ?? null;
}

/** 单条朗读按字数估算总超时（皮卡鱼 _e 口径）。 */
function estimateTimeoutMs(text: string, rate: number): number {
  const perChar = 220 / Math.max(0.5, Math.min(2, rate || 1));
  return Math.min(
    MAX_SPEAK_MS,
    Math.max(MIN_SPEAK_MS, Math.round(text.length * perChar + START_GRACE_MS))
  );
}

class SpeechManager {
  private current: {
    id: number;
    utterance: SpeechSynthesisUtterance | null;
    settled: boolean;
    resolve: (r: SpeakResult) => void;
    timer: ReturnType<typeof setTimeout> | null;
    started: boolean;
  } | null = null;
  private seq = 0;
  private voiceListeners: Set<() => void> = new Set();
  private disposed = false;

  constructor() {
    if (typeof window === "undefined") return;
    const s = synth();
    if (!s) return;
    // 语音列表异步加载： voiceschanged 触发后重取一次。
    if (typeof s.addEventListener === "function") {
      s.addEventListener("voiceschanged", this.onVoicesChanged);
    } else {
      s.onvoiceschanged = this.onVoicesChanged;
    }
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("pagehide", this.onPageHide);
  }

  private onVoicesChanged = () => {
    this.voiceListeners.forEach((fn) => fn());
  };

  private onVisibility = () => {
    if (document.visibilityState === "hidden") this.stop();
  };

  private onPageHide = () => {
    this.stop();
  };

  /** 订阅语音列表变化（音色加载完成后回调）。返回取消订阅函数。 */
  subscribeVoices(fn: () => void): () => void {
    this.voiceListeners.add(fn);
    return () => this.voiceListeners.delete(fn);
  }

  /** 等待目标语言音色出现；超时后返回当前已有列表（可能为空）。 */
  private waitForVoices(lang: string | undefined): Promise<SpeechSynthesisVoice[]> {
    const s = synth();
    if (!s) return Promise.resolve([]);

    const hasTarget = () => listVoices().some((v) => matchesLang(v, lang));
    if (hasTarget()) return Promise.resolve(listVoices());

    return new Promise<SpeechSynthesisVoice[]>((resolve) => {
      const deadline = Date.now() + VOICE_WAIT_MS;
      const tick = () => {
        if (hasTarget() || Date.now() >= deadline) {
          resolve(listVoices());
          return;
        }
        setTimeout(tick, VOICE_POLL_MS);
      };
      const off = this.subscribeVoices(tick);
      tick();
      // 兜底：监听函数被取消时也别挂死
      setTimeout(() => {
        off();
        resolve(listVoices());
      }, VOICE_WAIT_MS + VOICE_POLL_MS);
    });
  }

  /** 停止当前朗读（若有），上一条 Promise 以 cancelled 结算。 */
  stop(): void {
    const cur = this.current;
    if (!cur) return;
    this.settle(cur, { spoken: false, cancelled: true, reason: "cancelled" });
    const s = synth();
    try {
      s?.cancel();
    } catch {
      /* 引擎不响应时忽略 */
    }
  }

  private settle(
    cur: NonNullable<SpeechManager["current"]>,
    result: SpeakResult
  ): void {
    if (cur.settled) return;
    cur.settled = true;
    if (cur.timer) clearTimeout(cur.timer);
    if (cur.utterance) {
      cur.utterance.onend = null;
      cur.utterance.onerror = null;
      cur.utterance.onstart = null;
      cur.utterance = null;
    }
    if (this.current === cur) this.current = null;
    cur.resolve(result);
  }

  private isCurrent(cur: NonNullable<SpeechManager["current"]>): boolean {
    return this.current === cur && cur.id === this.seq;
  }

  /**
   * 朗读一段文本。同一时刻只保留一条：新调用先打断上一条。
   * 返回 Promise，resolve 时给出 spoken / cancelled / reason。
   */
  speak(text: string, opts: SpeakOptions = {}): Promise<SpeakResult> {
    const cleaned = (text || "").trim();
    // 先打断上一条
    this.stop();

    if (this.disposed || !speechSupported()) {
      return Promise.resolve({ spoken: false, reason: "unsupported" });
    }
    if (!cleaned) {
      return Promise.resolve({ spoken: false, reason: "invalid-argument" });
    }

    const s = synth()!;
    const id = ++this.seq;
    const rate = Math.max(0.5, Math.min(2, Number(opts.rate) || 1));
    const lang = opts.lang || DEFAULT_LANG;

    return new Promise<SpeakResult>((resolve) => {
      const cur: NonNullable<SpeechManager["current"]> = {
        id,
        utterance: null,
        settled: false,
        resolve,
        timer: null,
        started: false
      };
      this.current = cur;

      const fail = (reason: string) => this.settle(cur, { spoken: false, reason });

      void this.waitForVoices(lang)
        .then((voices) => {
          if (!this.isCurrent(cur)) return;
          const voice = pickVoice(voices, { ...opts, lang, rate });
          if (!voice) {
            fail("no-voice");
            return;
          }
          this.utter(cur, voice, cleaned, rate, lang, opts.startTimeoutMs ?? 0);
        })
        .catch(() => fail("failed"));
    });
  }

  private utter(
    cur: NonNullable<SpeechManager["current"]>,
    voice: SpeechSynthesisVoice,
    text: string,
    rate: number,
    lang: string,
    startTimeoutMs: number
  ): void {
    const s = synth()!;
    let utterance: SpeechSynthesisUtterance;
    try {
      utterance = new SpeechSynthesisUtterance(text);
    } catch {
      this.settle(cur, { spoken: false, reason: "failed" });
      return;
    }
    cur.utterance = utterance;

    utterance.lang = lang;
    utterance.voice = voice;
    utterance.rate = rate;

    utterance.onstart = () => {
      if (this.isCurrent(cur)) cur.started = true;
    };
    utterance.onend = () => {
      if (this.isCurrent(cur)) this.settle(cur, { spoken: true });
    };
    utterance.onerror = (ev) => {
      if (!this.isCurrent(cur)) return;
      const reason = ev?.error || "failed";
      this.settle(cur, { spoken: false, reason });
    };

    // 开口超时兜底：到点仍未 onstart，判定引擎没接上，主动释放。
    if (startTimeoutMs > 0) {
      cur.timer = setTimeout(() => {
        if (!this.isCurrent(cur)) return;
        let speaking = false;
        try {
          speaking = !!s.speaking || !!s.pending;
        } catch {
          /* 忽略 */
        }
        if (!speaking) {
          this.settle(cur, { spoken: false, reason: "not-started" });
          try {
            s.cancel();
          } catch {
            /* 忽略 */
          }
        }
      }, startTimeoutMs);
    }

    // 整体总超时兜底：长对局后引擎卡死、队列永不回调时主动判超时。
    setTimeout(() => {
      if (!this.isCurrent(cur)) return;
      this.settle(cur, { spoken: false, reason: "timeout" });
      try {
        s.cancel();
      } catch {
        /* 忽略 */
      }
    }, estimateTimeoutMs(text, rate));

    if (s.paused) {
      try {
        s.resume();
      } catch {
        /* 忽略 */
      }
    }
    try {
      s.speak(utterance);
    } catch {
      this.settle(cur, { spoken: false, reason: "failed" });
    }
  }

  /** 是否有朗读正在进行（含排队）。 */
  isSpeaking(): boolean {
    return this.current !== null;
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    const s = synth();
    if (!s) return;
    if (typeof s.removeEventListener === "function") {
      s.removeEventListener("voiceschanged", this.onVoicesChanged);
    } else {
      s.onvoiceschanged = null;
    }
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("pagehide", this.onPageHide);
  }
}

let manager: SpeechManager | null = null;

function getManager(): SpeechManager {
  if (!manager) manager = new SpeechManager();
  return manager;
}

/** 列出当前系统可用音色（异步加载完成后调用）。 */
export function listSystemVoices(): SpeechSynthesisVoice[] {
  return listVoices();
}

/** 朗读一段着法文案；参数透传给底层管理器。 */
export function speakMove(text: string, opts: SpeakOptions = {}): Promise<SpeakResult> {
  return getManager().speak(text, opts);
}

/** 停止当前朗读。 */
export function stopSpeech(): void {
  getManager().stop();
}

/** 是否正在朗读。 */
export function isSpeaking(): boolean {
  return getManager().isSpeaking();
}
