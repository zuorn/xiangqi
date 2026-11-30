// 引擎的绝杀评分用一个大整数哨兵表示：绝对值远高于任何正常的 centipawn 评分。
// 正数为红方绝杀、负数为黑方绝杀；MATE_SCORE - |score| 即剩余步数。
// 评估条、局势图等共用这套约定，避免把"已绝杀"当成"只是大优势"而画不满。
export const MATE_SCORE = 30000;

// 判定绝杀分的门槛。正常引擎评分极少超过 ±3000，留足余量即可。
export const MATE_THRESHOLD = 20000;

export function isMateScore(score: number | null | undefined): boolean {
  return score != null && Math.abs(score) >= MATE_THRESHOLD;
}
