import { defineStore } from "pinia";
import {
  DEFAULT_SHORTCUTS,
  type KeyCombo
} from "../services/shortcuts";
import type { ReviewLimits } from "../services/review";

const BOARD_KEY = "ui.boardPrefs";
const SKIN_KEY = "ui.skinPrefs";
const SHORTCUT_KEY = "ui.shortcuts";
const REVIEW_KEY = "ui.reviewPrefs";
const ASSIST_KEY = "ui.assistPrefs";
const SPEECH_KEY = "ui.speechPrefs";

/** 走子动画速度：关 / 快 / 标准 / 慢。"off" 等价于关闭动画。 */
export type AnimateSpeed = "off" | "fast" | "normal" | "slow";
/** 走棋标记：旋转光圈（柔白光晕 + 流光）或方框。 */
export type LastMoveMark = "ring" | "box";
/** 选子样式：抬起（弹簧放大 + 上浮 + 光晕）或选择框。 */
export type SelectionStyle = "lift" | "box";
/** 光圈旋转速度：慢 / 标准 / 快。 */
export type RingSpeed = "slow" | "normal" | "fast";
/** 推演箭头颜色：橙 / 蓝 / 绿 / 紫。 */
export type SketchColor = "orange" | "blue" | "green" | "purple";
/** 推演箭头粗细：细 / 标准 / 粗。 */
export type SketchWidth = "thin" | "normal" | "bold";

/** 各档走子动画时长（毫秒）。 */
export const ANIMATE_MS: Record<Exclude<AnimateSpeed, "off">, number> = {
  fast: 200,
  normal: 350,
  slow: 500
};

/** 各档光圈流光一圈的周期（毫秒），越大转得越慢。 */
export const RING_PERIOD: Record<RingSpeed, number> = {
  slow: 7200,
  normal: 4200,
  fast: 2200
};

export interface BoardPrefs {
  /** 引擎提示箭头（最佳着法与其它着法） */
  tips: boolean;
  /** 走子动画速度；"off" 时棋子直接跳到目标格 */
  animateSpeed: AnimateSpeed;
  /** 最后一步落子处的标记样式 */
  lastMoveMark: LastMoveMark;
  /** 点选棋子时的表现 */
  selectionStyle: SelectionStyle;
  /** 受威胁且无保护的己方棋子标红晕 */
  showThreat: boolean;
  /** 选中棋子后标出全部合法落点，并标出走进去会被吃的点 */
  moveHints: boolean;
  /** 棋盘上下两侧标出九条纵线的线路编号（红/黑各按自己的从右到左一~九） */
  coords: boolean;
  /** 光圈（选中光晕 / 落子流光）旋转速度 */
  ringSpeed: RingSpeed;
  /** 光晕深浅：0–100，同时控制落子/选中白光晕与受威胁红晕的浓淡 */
  haloStrength: number;
  /** 光晕粗细：0–100，控制光晕光带的内外宽度 */
  haloWidth: number;
  /** 推演箭头（手绘）：开启后可在棋盘上拖出箭头 */
  sketchArrows: boolean;
  /** 推演箭头颜色档 */
  sketchColor: SketchColor;
  /** 推演箭头粗细档 */
  sketchWidth: SketchWidth;
}

export const DEFAULT_BOARD_PREFS: BoardPrefs = {
  tips: true,
  animateSpeed: "normal",
  lastMoveMark: "ring",
  selectionStyle: "lift",
  showThreat: true,
  moveHints: true,
  coords: true,
  ringSpeed: "normal",
  haloStrength: 64,
  haloWidth: 64,
  sketchArrows: true,
  sketchColor: "orange",
  sketchWidth: "normal"
};

/**
 * 皮肤偏好：
 * - 棋盘：空字符串或 "builtin:<id>" 表示内置主题（见 services/boardTheme），
 *   其余为用户在本机选择的图片路径（Tauri）或 data URL（浏览器调试）。
 * - 棋子：空字符串或 "builtin:assets" 表示默认木质贴图，
 *   "builtin:<id>" 表示内置材质（见 services/pieceTheme），
 *   其余为用户上传的一张材质图（会圆形裁切到棋子圆面并自动配字色）。
 */
export interface SkinPrefs {
  /** 棋子皮肤：默认贴图 / 内置材质 / 自定义材质图 */
  piece: string;
  /** 棋盘皮肤：内置主题（builtin:<id>）或一张自定义棋盘底图 */
  board: string;
  /** 深色模式用夜间棋盘：开启后未选具体棋盘时，深色用黑檀木、浅色用胡桃木 */
  darkBoard: boolean;
}

export const DEFAULT_SKIN_PREFS: SkinPrefs = {
  piece: "",
  board: "",
  darkBoard: true
};

function loadBoard(): BoardPrefs {
  try {
    const raw = localStorage.getItem(BOARD_KEY);
    if (!raw) return { ...DEFAULT_BOARD_PREFS };
    // 旧存档里还有单独的 animate 开关：读进来只用于迁移到 animateSpeed。
    const saved = JSON.parse(raw) as Partial<BoardPrefs> & { animate?: boolean };
    const speeds: AnimateSpeed[] = ["off", "fast", "normal", "slow"];
    const marks: LastMoveMark[] = ["ring", "box"];
    const styles: SelectionStyle[] = ["lift", "box"];
    const rings: RingSpeed[] = ["slow", "normal", "fast"];
    const sketchColors: SketchColor[] = ["orange", "blue", "green", "purple"];
    const sketchWidths: SketchWidth[] = ["thin", "normal", "bold"];
    return {
      tips: saved.tips !== false,
      animateSpeed: speeds.includes(saved.animateSpeed as AnimateSpeed)
        ? (saved.animateSpeed as AnimateSpeed)
        : saved.animate === false
          ? "off"
          : "normal",
      lastMoveMark: marks.includes(saved.lastMoveMark as LastMoveMark)
        ? (saved.lastMoveMark as LastMoveMark)
        : "ring",
      selectionStyle: styles.includes(saved.selectionStyle as SelectionStyle)
        ? (saved.selectionStyle as SelectionStyle)
        : "lift",
      showThreat: saved.showThreat !== false,
      // 与威胁红晕分开：只想看落点、不想看红晕的人可以各自开关
      moveHints: saved.moveHints !== false,
      coords: saved.coords !== false,
      ringSpeed: rings.includes(saved.ringSpeed as RingSpeed)
        ? (saved.ringSpeed as RingSpeed)
        : "normal",
      haloStrength:
        typeof saved.haloStrength === "number" &&
        Number.isFinite(saved.haloStrength)
          ? Math.min(100, Math.max(0, Math.round(saved.haloStrength)))
          : 64,
      haloWidth:
        typeof saved.haloWidth === "number" &&
        Number.isFinite(saved.haloWidth)
          ? Math.min(100, Math.max(0, Math.round(saved.haloWidth)))
          : 64,
      // 默认开启：老存档里没有这一项时按开启处理，只有显式关过才是关
      sketchArrows: saved.sketchArrows !== false,
      sketchColor: sketchColors.includes(saved.sketchColor as SketchColor)
        ? (saved.sketchColor as SketchColor)
        : "orange",
      sketchWidth: sketchWidths.includes(saved.sketchWidth as SketchWidth)
        ? (saved.sketchWidth as SketchWidth)
        : "normal"
    };
  } catch {
    return { ...DEFAULT_BOARD_PREFS };
  }
}

/** 快捷键偏好：总开关 + 各动作组合键。键位目前固定为默认值，仅支持整体启停与恢复默认。 */
export interface ShortcutPrefs {
  enabled: boolean;
  bindings: Record<string, KeyCombo>;
}

function loadShortcuts(): ShortcutPrefs {
  const fallback: ShortcutPrefs = {
    enabled: true,
    bindings: { ...DEFAULT_SHORTCUTS }
  };
  try {
    const raw = localStorage.getItem(SHORTCUT_KEY);
    if (!raw) return fallback;
    const saved = JSON.parse(raw) as Partial<ShortcutPrefs>;
    const bindings: Record<string, KeyCombo> = { ...DEFAULT_SHORTCUTS };
    if (saved.bindings && typeof saved.bindings === "object") {
      for (const id of Object.keys(DEFAULT_SHORTCUTS)) {
        const b = saved.bindings[id];
        if (b && typeof b.code === "string") bindings[id] = b;
      }
    }
    return { enabled: saved.enabled !== false, bindings };
  } catch {
    return fallback;
  }
}

function loadSkin(): SkinPrefs {
  try {
    const raw = localStorage.getItem(SKIN_KEY);
    if (!raw) return { ...DEFAULT_SKIN_PREFS };
    const saved = JSON.parse(raw) as Partial<SkinPrefs>;
    return {
      piece: typeof saved.piece === "string" ? saved.piece : "",
      board: typeof saved.board === "string" ? saved.board : "",
      darkBoard: saved.darkBoard !== false
    };
  } catch {
    return { ...DEFAULT_SKIN_PREFS };
  }
}

/** 走子评分灵敏度：宽松 / 标准 / 严格，决定每档损失的阈值。 */
export type ReviewLevel = "loose" | "standard" | "strict";

/**
 * 三档预设的阈值（胜率百分点）。标准档即 xiangqiai / lichess 的原始取值；
 * 严格档把边界收紧一半以上，宽松档放大。用户只选档位，不手改数字。
 */
export const REVIEW_PRESETS: Record<ReviewLevel, ReviewLimits> = {
  loose: { best: 0.8, excellent: 3.0, good: 7.0, inaccuracy: 14.0, mistake: 25.0 },
  standard: { best: 0.5, excellent: 2.0, good: 5.0, inaccuracy: 10.0, mistake: 20.0 },
  strict: { best: 0.3, excellent: 1.2, good: 3.5, inaccuracy: 7.0, mistake: 14.0 }
};

/** 档位说明，设置页直接取用 */
export const REVIEW_LEVELS: { id: ReviewLevel; label: string; hint: string }[] = [
  { id: "loose", label: "宽松", hint: "要好得多才降档" },
  { id: "standard", label: "标准", hint: "与参考站一致" },
  { id: "strict", label: "严格", hint: "稍差一点就降档" }
];

export interface ReviewPrefs {
  /** 灵敏度档位 */
  level: ReviewLevel;
  /** 实际生效的阈值，由 level 推导并随档位重置 */
  limits: ReviewLimits;
}

export const DEFAULT_REVIEW_PREFS: ReviewPrefs = {
  level: "standard",
  limits: { ...REVIEW_PRESETS.standard }
};

/** 辅助走子：走完一手先看评分，好着同步到实战、坏着拦下来问一句 */
export interface AssistPrefs {
  /** 软着（?!）也算可放行。关掉之后软着和错着一样先弹窗 */
  allowInaccuracy: boolean;
}

export const DEFAULT_ASSIST_PREFS: AssistPrefs = { allowInaccuracy: true };

/**
 * 着法朗读偏好：与音效（落子/吃子/将军提示音）相互独立，单独开关。
 * 音色与语速走系统 TTS（Web Speech），选择结果存在本机。
 */
export interface SpeechPrefs {
  /** 朗读总开关 */
  enabled: boolean;
  /** 语音语言，"auto" 跟随界面，否则取 BCP-47 码（zh-CN 等） */
  lang: string;
  /** 选中音色的 voiceURI；空串表示系统默认 */
  voiceUri: string;
  /** 语速 0.5–2 */
  rate: number;
}

export const DEFAULT_SPEECH_PREFS: SpeechPrefs = {
  enabled: false,
  lang: "auto",
  voiceUri: "",
  rate: 1
};

function loadAssist(): AssistPrefs {
  try {
    const raw = localStorage.getItem(ASSIST_KEY);
    if (!raw) return { ...DEFAULT_ASSIST_PREFS };
    const saved = JSON.parse(raw) as Partial<AssistPrefs>;
    return { allowInaccuracy: saved.allowInaccuracy !== false };
  } catch {
    return { ...DEFAULT_ASSIST_PREFS };
  }
}

function loadSpeech(): SpeechPrefs {
  const fallback = { ...DEFAULT_SPEECH_PREFS };
  try {
    const raw = localStorage.getItem(SPEECH_KEY);
    if (!raw) return fallback;
    const saved = JSON.parse(raw) as Partial<SpeechPrefs>;
    const rate = Number(saved.rate);
    return {
      enabled: saved.enabled === true,
      lang: typeof saved.lang === "string" && saved.lang ? saved.lang : fallback.lang,
      voiceUri: typeof saved.voiceUri === "string" ? saved.voiceUri : "",
      rate: Number.isFinite(rate)
        ? Math.max(0.5, Math.min(2, Math.round(rate * 100) / 100))
        : fallback.rate
    };
  } catch {
    return fallback;
  }
}

/** 五个阈值必须是有限正数且递增，否则整组作废（后端也会再兜一次） */
function sanitizeLimits(value: unknown): ReviewLimits | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const keys = ["best", "excellent", "good", "inaccuracy", "mistake"] as const;
  const out = {} as ReviewLimits;
  for (const k of keys) {
    const n = raw[k];
    if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return null;
    out[k] = n;
  }
  if (
    !(
      out.best <= out.excellent &&
      out.excellent <= out.good &&
      out.good <= out.inaccuracy &&
      out.inaccuracy <= out.mistake
    )
  ) {
    return null;
  }
  return out;
}

function loadReview(): ReviewPrefs {
  const fallback: ReviewPrefs = {
    level: DEFAULT_REVIEW_PREFS.level,
    limits: { ...DEFAULT_REVIEW_PREFS.limits }
  };
  try {
    const raw = localStorage.getItem(REVIEW_KEY);
    if (!raw) return fallback;
    const saved = JSON.parse(raw) as Partial<ReviewPrefs>;
    const levels: ReviewLevel[] = ["loose", "standard", "strict"];
    const level = levels.includes(saved.level as ReviewLevel)
      ? (saved.level as ReviewLevel)
      : DEFAULT_REVIEW_PREFS.level;
    const limits = sanitizeLimits(saved.limits);
    return { level, limits: limits ?? { ...REVIEW_PRESETS[level] } };
  } catch {
    return fallback;
  }
}

/** 界面偏好（棋盘显示类）：改动即落盘，无需点确定 */
export const useSettingsStore = defineStore("settings", {
  state: () => ({
    board: loadBoard(),
    skin: loadSkin(),
    shortcuts: loadShortcuts(),
    review: loadReview(),
    assist: loadAssist(),
    speech: loadSpeech()
  }),
  actions: {
    setBoard(patch: Partial<BoardPrefs>) {
      this.board = { ...this.board, ...patch };
      localStorage.setItem(BOARD_KEY, JSON.stringify(this.board));
    },
    resetBoard() {
      this.board = { ...DEFAULT_BOARD_PREFS };
      localStorage.setItem(BOARD_KEY, JSON.stringify(this.board));
    },
    setSkin(patch: Partial<SkinPrefs>) {
      this.skin = { ...this.skin, ...patch };
      localStorage.setItem(SKIN_KEY, JSON.stringify(this.skin));
    },
    resetSkin() {
      this.skin = { ...DEFAULT_SKIN_PREFS };
      localStorage.setItem(SKIN_KEY, JSON.stringify(this.skin));
    },
    setShortcutEnabled(enabled: boolean) {
      this.shortcuts = { ...this.shortcuts, enabled };
      localStorage.setItem(SHORTCUT_KEY, JSON.stringify(this.shortcuts));
    },
    resetShortcuts() {
      this.shortcuts = { enabled: true, bindings: { ...DEFAULT_SHORTCUTS } };
      localStorage.setItem(SHORTCUT_KEY, JSON.stringify(this.shortcuts));
    },
    /** 切灵敏度档：阈值随档位重置为该档预设，不做累积微调 */
    setReviewLevel(level: ReviewLevel) {
      this.review = { level, limits: { ...REVIEW_PRESETS[level] } };
      localStorage.setItem(REVIEW_KEY, JSON.stringify(this.review));
    },
    resetReview() {
      this.review = {
        level: DEFAULT_REVIEW_PREFS.level,
        limits: { ...DEFAULT_REVIEW_PREFS.limits }
      };
      localStorage.setItem(REVIEW_KEY, JSON.stringify(this.review));
    },
    setAssist(patch: Partial<AssistPrefs>) {
      this.assist = { ...this.assist, ...patch };
      localStorage.setItem(ASSIST_KEY, JSON.stringify(this.assist));
    },
    resetAssist() {
      this.assist = { ...DEFAULT_ASSIST_PREFS };
      localStorage.setItem(ASSIST_KEY, JSON.stringify(this.assist));
    },
    setSpeech(patch: Partial<SpeechPrefs>) {
      this.speech = { ...this.speech, ...patch };
      localStorage.setItem(SPEECH_KEY, JSON.stringify(this.speech));
    },
    resetSpeech() {
      this.speech = { ...DEFAULT_SPEECH_PREFS };
      localStorage.setItem(SPEECH_KEY, JSON.stringify(this.speech));
    }
  }
});
