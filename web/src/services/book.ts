import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "./ipc";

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
  // 云库对该着法没有评估数据时返回 ??，不能当作 0 分（均势）显示。
  scoreUnknown?: boolean;
  winRate: number;
  win: number;
  draw: number;
  lost: number;
  note: string | null;
  source: string;
}

export interface CloudBookItem {
  mv: string;
  score: number;
  scoreUnknown: boolean;
  rank: number;
  note: string | null;
  winRate: number;
  drawRate: number;
  lossRate: number;
}

export type MasterCategory = "all" | "games" | "books";
export type MasterResult = "red" | "draw" | "black";
export type MasterSort = "new" | "old";

export interface MasterLookupOptions {
  category?: MasterCategory;
  q?: string;
  yearFrom?: number | null;
  yearTo?: number | null;
  result?: MasterResult | null;
  move?: string | null;
  page?: number;
  limit?: number;
  withStats?: boolean;
  sort?: MasterSort;
}

export interface MasterMoveStat {
  mv: string;
  games: number;
  redWin: number;
  draw: number;
  blackWin: number;
}

export interface MasterGame {
  recordId: string;
  node: number;
  mirror: boolean;
  title: string;
  red: string;
  black: string;
  event: string;
  date: string;
  round: string;
  year: number | null;
  result: MasterResult | "unknown";
  source: {
    kind: string;
    book: string;
    no: number | null;
  };
  nextMove: string;
}

export interface MasterLookupResult {
  pos: string;
  total: number;
  page: number;
  limit: number;
  games: MasterGame[];
  stats: {
    games: number;
    redWin: number;
    draw: number;
    blackWin: number;
    moves: MasterMoveStat[];
  } | null;
}

export interface MasterBar {
  red: number;
  draw: number;
  black: number;
}

// 解析象棋云库 queryall 返回：
// move:c3c4,score:1,rank:2,note:! (44-02),winrate:1.87,drawrate:96.40,lossrate:1.73
// score 恒为红方视角（已实测：红方多子为正值、黑方走棋时同一局面为负值），?? 表示未知。
export function parseCloudBook(raw: string): CloudBookItem[] {
  const text = raw.trim();
  if (!text || ["unknown", "checkmate", "stalemate", "invalid board"].includes(text)) {
    return [];
  }
  const items: CloudBookItem[] = [];
  for (const part of text.split("|")) {
    const fields: Record<string, string> = {};
    for (const chunk of part.split(",")) {
      const sep = chunk.indexOf(":");
      if (sep > 0) fields[chunk.slice(0, sep).trim()] = chunk.slice(sep + 1).trim();
    }
    if (!fields.move) continue;
    const rawScore = (fields.score ?? "").trim();
    const value = rawScore === "" || rawScore === "??" ? Number.NaN : Number(rawScore);
    const scoreUnknown = !Number.isFinite(value);
    items.push({
      mv: fields.move,
      score: scoreUnknown ? 0 : Math.round(value),
      scoreUnknown,
      rank: Number(fields.rank ?? 0) || 0,
      note: fields.note || null,
      winRate: Number(fields.winrate ?? 0) || 0,
      drawRate: Number(fields.drawrate ?? 0) || 0,
      lossRate: Number(fields.lossrate ?? 0) || 0
    });
  }
  return items;
}

const MASTER_API = "https://xiangqiai.com/api/positions/lookup";

// 与网页版一致：最大余数法分配 100%，避免 33/33/33 显示为 99。
export function percentTriple(red: number, draw: number, black: number): MasterBar {
  const values = [red, draw, black].map((v) => Math.max(0, Number(v) || 0));
  const total = values[0] + values[1] + values[2];
  if (total === 0) return { red: 0, draw: 0, black: 0 };
  const exact = values.map((v) => (v * 100) / total);
  const base = exact.map(Math.floor);
  let left = 100 - base.reduce((sum, v) => sum + v, 0);
  const order = exact
    .map((v, i) => ({ frac: v - base[i], i }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const item of order) {
    if (left <= 0) break;
    base[item.i] += 1;
    left -= 1;
  }
  return { red: base[0], draw: base[1], black: base[2] };
}

function int(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.floor(n) : 0;
}

function parseMasterGame(raw: any): MasterGame {
  const source = raw?.source ?? {};
  const result = ["red", "draw", "black"].includes(raw?.result) ? raw.result : "unknown";
  return {
    recordId: String(raw?.record_id ?? ""),
    node: int(raw?.node),
    mirror: Boolean(raw?.mirror),
    title: String(raw?.title ?? ""),
    red: String(raw?.red ?? ""),
    black: String(raw?.black ?? ""),
    event: String(raw?.event ?? ""),
    date: String(raw?.date ?? ""),
    round: String(raw?.round ?? ""),
    year: raw?.year == null ? null : int(raw.year),
    result,
    source: {
      kind: String(source.kind ?? ""),
      book: String(source.book ?? ""),
      no: source.no == null ? null : int(source.no)
    },
    nextMove: String(raw?.next_move ?? "")
  };
}

function parseMasterResult(raw: any): MasterLookupResult {
  const data = raw?.data ?? {};
  const stats = data.stats
    ? {
        games: int(data.stats.games),
        redWin: int(data.stats.red_win),
        draw: int(data.stats.draw),
        blackWin: int(data.stats.black_win),
        moves: (Array.isArray(data.stats.moves) ? data.stats.moves : []).map((m: any) => ({
          mv: String(m?.move ?? ""),
          games: int(m?.games),
          redWin: int(m?.red_win),
          draw: int(m?.draw),
          blackWin: int(m?.black_win)
        }))
      }
    : null;
  return {
    pos: String(data.pos ?? ""),
    total: int(data.total),
    page: int(data.page) || 1,
    limit: int(data.limit) || 20,
    stats,
    games: (Array.isArray(data.games) ? data.games : []).map(parseMasterGame)
  };
}

// 网页版 xiangqiai.com 的大师谱接口：POST /api/positions/lookup。
// Tauri 环境走 Rust 代理；浏览器调试环境保留直接 fetch。
export async function masterLookup(
  fen: string,
  options: MasterLookupOptions = {}
): Promise<MasterLookupResult> {
  const body: Record<string, unknown> = { fen, scopes: ["official"] };
  if (options.category && options.category !== "all") body.category = options.category;
  if (options.q) body.q = options.q;
  if (options.yearFrom != null) body.year_from = options.yearFrom;
  if (options.yearTo != null) body.year_to = options.yearTo;
  if (options.result) body.result = options.result;
  if (options.move) body.move = options.move;
  if (options.page && options.page > 1) body.page = options.page;
  if (options.limit && options.limit !== 20) body.limit = options.limit;
  if (options.withStats === false) body.with_stats = false;
  if (options.sort === "old") body.sort = options.sort;

  // Tauri 里由 Rust 代理请求，避免 WebView 的 CORS / 网络策略导致 Failed to fetch。
  if (inTauri()) {
    const json = await invoke<any>("master_book_lookup", { fen, payload: body });
    if (json?.code !== 0) throw new Error(json?.msg || "大师谱查询失败");
    return parseMasterResult(json);
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(MASTER_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`大师谱请求失败（HTTP ${response.status}）`);
    const json = await response.json();
    if (json?.code !== 0) throw new Error(json?.msg || "大师谱查询失败");
    return parseMasterResult(json);
  } finally {
    window.clearTimeout(timer);
  }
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
    invoke<BookHit[]>("book_query", { fen, offManual }),
  cloudQuery: (fen: string) => invoke<string>("cloud_book_query", { fen }),
  cloudNames: (fen: string, moves: string[]) =>
    invoke<string[]>("cloud_book_names", { fen, moves })
};
