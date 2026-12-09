/**
 * 键盘快捷键注册表：
 * - 各动作（翻谱 / 引擎 / 棋局 / 显示 / 帮助）的默认组合键集中在这里定义；
 * - 设置页按这份注册表渲染分组列表，全局键盘监听按它匹配组合键；
 * - App.vue 把需要页面层闭环的动作（打开导入 / 保存弹窗、进入摆棋等）注册进来，
 *   其余能直接落到 store 的动作在分发器里调用。
 */

export interface KeyCombo {
  /** KeyboardEvent.code，如 ArrowLeft / KeyA / KeyS；空格为 Space */
  code: string;
  /** 是否需要按住 Ctrl（Win/Linux）/ Cmd（macOS 视同 Ctrl 处理） */
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
}

export type ShortcutGroup = "nav" | "engine" | "game" | "display" | "help";

export interface ShortcutDef {
  id: string;
  group: ShortcutGroup;
  label: string;
  combo: KeyCombo;
  /** 工具栏 / 按钮上的副标题说明，设置列表里作提示用 */
  hint?: string;
}

/** 组合键 → 中文/符号标签，设置列表右侧的按键胶囊按这个渲染 */
export function comboLabel(combo: KeyCombo): string[] {
  // Shift + / 打出来的就是「?」，直接按问号展示，不拆成 Shift、/ 两格
  if (combo.shift && !combo.ctrl && !combo.alt && combo.code === "Slash") {
    return ["?"];
  }
  const parts: string[] = [];
  if (combo.ctrl) parts.push("Ctrl");
  if (combo.alt) parts.push("Alt");
  if (combo.shift) parts.push("Shift");
  const keyLabel = KEY_LABELS[combo.code] ?? codeToKey(combo.code);
  parts.push(keyLabel);
  return parts;
}

function codeToKey(code: string): string {
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Numpad")) return code.slice(6);
  return code;
}

const KEY_LABELS: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Space: "空格",
  Escape: "Esc",
  Slash: "/",
  Period: ".",
  Comma: ","
};

/** 默认快捷键表：与参考设置页分组、键位一一对应。 */
export const SHORTCUT_DEFS: ShortcutDef[] = [
  // 翻谱
  { id: "nav.prev", group: "nav", label: "上一步", combo: { code: "ArrowLeft" } },
  { id: "nav.next", group: "nav", label: "下一步", combo: { code: "ArrowRight" } },
  { id: "nav.first", group: "nav", label: "回到开头", combo: { code: "ArrowUp" } },
  { id: "nav.last", group: "nav", label: "跳到最后", combo: { code: "ArrowDown" } },
  { id: "nav.autoPlay", group: "nav", label: "自动播放", combo: { code: "Space" } },

  // 引擎
  { id: "engine.analyze", group: "engine", label: "分析模式", combo: { code: "KeyA" } },
  { id: "engine.red", group: "engine", label: "引擎执红", combo: { code: "KeyR" } },
  { id: "engine.black", group: "engine", label: "引擎执黑", combo: { code: "KeyB" } },
  { id: "engine.playNow", group: "engine", label: "立即出着", combo: { code: "KeyG" } },
  { id: "engine.swap", group: "engine", label: "换着", combo: { code: "KeyX" } },

  // 棋局
  { id: "game.new", group: "game", label: "新局", combo: { code: "KeyN" } },
  { id: "game.import", group: "game", label: "导入", combo: { code: "KeyI" } },
  { id: "game.save", group: "game", label: "保存 / 分享", combo: { code: "KeyS", ctrl: true } },
  { id: "game.edit", group: "game", label: "编辑局面", combo: { code: "KeyE" } },
  // 只在推演/回看中生效：按下后回到最新实战局面（其它场景的 Esc 仍交给弹窗/菜单）
  {
    id: "link.exitDeviation",
    group: "game",
    label: "回实战",
    combo: { code: "Escape" },
    hint: "推演或回看历史着法时回到最新实战局面"
  },

  // 显示
  { id: "display.flip", group: "display", label: "翻转棋盘", combo: { code: "KeyF" } },
  { id: "display.mirror", group: "display", label: "左右翻转", combo: { code: "KeyM" } },
  { id: "display.boardStyle", group: "display", label: "平面 / 3D立体", combo: { code: "Digit3" } },
  { id: "display.viewpoint", group: "display", label: "调整视角", combo: { code: "KeyV" } },
  { id: "display.pure", group: "display", label: "标准 / 纯净", combo: { code: "KeyP" } },

  // 帮助
  { id: "help.shortcuts", group: "help", label: "快捷键一览", combo: { code: "Slash", shift: true } }
];

export const SHORTCUT_GROUPS: { id: ShortcutGroup; title: string }[] = [
  { id: "nav", title: "翻谱" },
  { id: "engine", title: "引擎" },
  { id: "game", title: "棋局" },
  { id: "display", title: "显示" },
  { id: "help", title: "帮助" }
];

export const DEFAULT_SHORTCUTS: Record<string, KeyCombo> = Object.fromEntries(
  SHORTCUT_DEFS.map((d) => [d.id, d.combo])
);

/** 事件与组合键是否匹配：ctrl/meta 一并视为 Ctrl 修饰。 */
export function matchCombo(e: KeyboardEvent, combo: KeyCombo): boolean {
  const ctrlDown = e.ctrlKey || e.metaKey;
  if (!!combo.ctrl !== ctrlDown) return false;
  if (!!combo.alt !== e.altKey) return false;
  // Shift + / 就是「?」：key 已经是问号就直接命中，
  // 不依赖 shiftKey（不同键盘布局、输入法下这个修饰位不一定可靠）
  if (
    combo.code === "Slash" &&
    combo.shift &&
    !combo.ctrl &&
    !combo.alt &&
    (e.key === "?" || e.key === "？")
  ) {
    return true;
  }
  if (!!combo.shift !== e.shiftKey) return false;
  return e.code === combo.code;
}

type ActionHandler = (() => void) | (() => Promise<void>);

/** 页面层动作注册表：id → 处理器。store 可直接完成的动作不经过这里。 */
const handlers = new Map<string, ActionHandler>();

export function registerShortcutHandler(id: string, fn: ActionHandler): void {
  handlers.set(id, fn);
}

export function unregisterShortcutHandler(id: string): void {
  handlers.delete(id);
}

export function shortcutHandler(id: string): ActionHandler | undefined {
  return handlers.get(id);
}
