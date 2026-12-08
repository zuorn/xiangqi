import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type ReviewMode = "quick" | "standard" | "thorough";

export type MoveClass =
  | "best"
  | "excellent"
  | "good"
  | "inaccuracy"
  | "mistake"
  | "blunder"
  | "missedWin";

export type MoveBadge = "brilliant" | "great" | "book" | "miss" | "slow";

export interface ReviewedMove {
  ply: number;
  mv: string;
  cn: string;
  red: boolean;
  before: number;
  after: number;
  loss: number;
  class: MoveClass;
  badge: MoveBadge | null;
  bestMv: string | null;
  cpBefore: number | null;
  mateBefore: number | null;
}

export interface ClassCounts {
  best: number;
  excellent: number;
  good: number;
  inaccuracy: number;
  mistake: number;
  blunder: number;
  missedWin: number;
}

export interface SideStat {
  accuracy: number;
  avgLoss: number;
  moves: number;
  counts: ClassCounts;
}

export interface ReviewDone {
  items: ReviewedMove[];
  red: SideStat;
  black: SideStat;
}

export interface ReviewScan {
  done: number;
  total: number;
}

export interface ReviewProgress {
  completed: number;
  total: number;
  item: ReviewedMove;
}

export interface ReviewStartRequest {
  fen: string;
  moves: string[];
  enginePath: string;
  options: Record<string, string>;
  protocol: string;
  mode: ReviewMode;
  limits?: ReviewLimits | null;
}

/** 每步损失的档边界，单位是胜率百分点。改设置页的「灵敏度」就是改这五个数。 */
export interface ReviewLimits {
  best: number;
  excellent: number;
  good: number;
  inaccuracy: number;
  mistake: number;
}

/** 单步评级的入参：已经有实时分数时用它，纯计算 */
export interface RateRequest {
  beforeCp: number | null;
  beforeMate: number | null;
  afterCp: number | null;
  afterMate: number | null;
  best: boolean;
  limits?: ReviewLimits | null;
}

/** 没有实时分数时的补算入参：另起会话搜走前/走后两个局面 */
export interface StepRateRequest {
  fenBefore: string;
  fenAfter: string;
  mv: string;
  enginePath: string;
  options: Record<string, string>;
  protocol: string;
  depth?: number | null;
  limits?: ReviewLimits | null;
}

export interface RateResult {
  class: MoveClass;
  loss: number;
  before: number;
  after: number;
  best: boolean;
}

export const reviewIpc = {
  start: (req: ReviewStartRequest) => invoke<void>("review_start", { req }),
  cancel: () => invoke<void>("review_cancel"),
  /** 用已有的实时分数算这一步的好坏 */
  rate: (req: RateRequest) => invoke<RateResult>("review_rate", { req }),
  /** 引擎没在分析时，临时补搜两个局面来算这一步的好坏 */
  stepRate: (req: StepRateRequest) => invoke<RateResult>("review_step_rate", { req }),
  onScan: (cb: (scan: ReviewScan) => void) =>
    listen<ReviewScan>("review://scan", (e) => cb(e.payload)),
  onProgress: (cb: (progress: ReviewProgress) => void) =>
    listen<ReviewProgress>("review://progress", (e) => cb(e.payload)),
  onDone: (cb: (done: ReviewDone) => void) =>
    listen<ReviewDone>("review://done", (e) => cb(e.payload)),
  onError: (cb: (message: string) => void) =>
    listen<{ message: string }>("review://error", (e) => cb(e.payload.message))
};
