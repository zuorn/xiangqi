import { invoke } from "@tauri-apps/api/core";

export type BookRule =
  | "BEST_SCORE"
  | "BEST_WINRATE"
  | "POSITIVE_RANDOM"
  | "FULL_RANDOM";

export interface BookSettings {
  enabled: boolean;
  books: string[];
  moveRule: BookRule;
  offManualSteps: number;
  delayStart: number;
  delayEnd: number;
}

export interface BookHit {
  mv: string;
  cn: string;
  score: number;
  winRate: number;
  win: number;
  draw: number;
  lost: number;
  note: string | null;
  source: string;
}

export function friendlyBookError(e: unknown): string {
  switch (String(e)) {
    case "open_failed":
      return "无法打开该文件（不是有效的开局库）";
    case "bad_path":
      return "请选择开局库文件";
    case "bad_fen":
      return "局面无效";
    case "bad_rule":
      return "排序方式无效";
    case "save_failed":
      return "保存开局库设置失败";
    default:
      return String(e);
  }
}

export const bookIpc = {
  settings: () => invoke<BookSettings>("book_settings"),
  add: (path: string) => invoke<BookSettings>("book_add", { path }),
  remove: (path: string) => invoke<BookSettings>("book_remove", { path }),
  setEnabled: (enabled: boolean) =>
    invoke<BookSettings>("book_set_enabled", { enabled }),
  setMoveRule: (rule: BookRule) =>
    invoke<BookSettings>("book_set_move_rule", { rule }),
  setOffManual: (value: number) =>
    invoke<BookSettings>("book_set_off_manual", { value }),
  setDelay: (start: number, end: number) =>
    invoke<BookSettings>("book_set_delay", { start, end }),
  query: (fen: string, offManual: boolean) =>
    invoke<BookHit[]>("book_query", { fen, offManual })
};
