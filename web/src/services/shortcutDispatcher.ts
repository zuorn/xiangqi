import { useEditStore } from "../stores/edit";
import { useEngineStore } from "../stores/engine";
import { useGameStore } from "../stores/game";
import { useLinkStore } from "../stores/link";
import { useNavStore } from "../stores/nav";
import { useSettingsStore } from "../stores/settings";
import { useViewStore } from "../stores/view";
import {
  SHORTCUT_DEFS,
  matchCombo,
  shortcutHandler,
  type ShortcutDef
} from "./shortcuts";

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * 全局快捷键分发：在 App 挂载时挂上，卸载时摘除。
 * - 总开关关闭、页面层不处于可下棋状态、焦点在输入控件内时一律不响应；
 * - 命中注册过的页面层动作（导入 / 保存 / 摆棋 / 打开设置）后走 App 闭包，
 *   其余直接落到对应 store。
 */
export function attachShortcuts(opts: { isActive: () => boolean }): () => void {
  const onKey = (e: KeyboardEvent) => {
    const prefs = useSettingsStore();
    if (!prefs.shortcuts.enabled) return;
    if (!opts.isActive()) return;
    if (isEditableTarget(e.target)) return;

    for (const def of SHORTCUT_DEFS) {
      const combo = prefs.shortcuts.bindings[def.id] ?? def.combo;
      if (!matchCombo(e, combo)) continue;
      // 「回实战」只在推演/回看中拦截：其余时候放行，别抢弹窗/右键菜单的 Esc；
      // 摆棋模式下 Esc 是「取消摆棋」，这里必须让位
      if (def.id === "link.exitDeviation") {
        if (useEditStore().active) continue;
        if (!useLinkStore().deviated && !useGameStore().trialMode) continue;
      }
      e.preventDefault();
      e.stopPropagation();
      void dispatch(def);
      return;
    }
  };

  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}

async function dispatch(def: ShortcutDef): Promise<void> {
  const game = useGameStore();
  const engine = useEngineStore();
  const nav = useNavStore();
  const edit = useEditStore();
  const view = useViewStore();

  const registered = shortcutHandler(def.id);
  if (registered) {
    await registered();
    return;
  }

  switch (def.id) {
    // 翻谱
    case "nav.prev":
      nav.prev();
      break;
    case "nav.next":
      nav.next();
      break;
    case "nav.first":
      nav.first();
      break;
    case "nav.last":
      nav.last();
      break;
    case "nav.autoPlay":
      nav.togglePlay();
      break;

    // 引擎
    case "engine.analyze":
      if (engine.analyzing) {
        await engine.stop();
      } else {
        await engine.start(game.fen, game.history, {
          ply: game.history.length,
          redToMove: game.redGo
        });
      }
      break;
    case "engine.red":
      await game.toggleEngineSide("red");
      break;
    case "engine.black":
      await game.toggleEngineSide("black");
      break;
    case "engine.playNow":
      await game.playOneMove();
      break;
    case "engine.swap":
      await game.swapMove();
      break;
    case "link.exitDeviation":
      // 推演 / 回看历史着法时按 Esc 回到最新实战局面（连线保持连接）
      await nav.exitTrial();
      break;

    // 显示
    case "display.flip":
      game.toggleFlip();
      break;
    case "display.mirror":
      // 摆棋模式下左右翻转的是正在编辑的局面；对弈时只做画面镜像
      if (edit.active) edit.mirror();
      else view.toggleMirror();
      break;
    case "display.pure":
      view.togglePure();
      break;
    case "display.boardStyle":
    case "display.viewpoint":
      game.message = "当前版本暂不支持 3D 立体 / 视角调整";
      break;

    default:
      break;
  }
}
