// 棋盘走子动画的"占用时间"。
// 用途：引擎在很短思考时间下可能连续出着，若不排队，后一着会在前一着动画
// 未完时就开始，导致画面被反复截断、看起来像"没有动画"。引擎着法应用前
// 先等待棋盘空闲，即可保证每一着都有完整可见的动画。

let busyUntil = 0;

// 异常情况下等待的上限，避免阻塞过久。
// 需大于「慢」档的走子时长（500ms），否则慢速动画会被下一着截断。
const WAIT_CAP_MS = 600;

export function noteBoardBusy(durationMs: number): void {
  if (typeof performance === "undefined") return;
  const end = performance.now() + durationMs;
  if (end > busyUntil) busyUntil = end;
}

export function clearBoardBusy(): void {
  busyUntil = 0;
}

function remaining(): number {
  if (typeof performance === "undefined") return 0;
  return Math.max(0, busyUntil - performance.now());
}

export function waitBoardIdle(): Promise<void> {
  const left = remaining();
  if (left <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    setTimeout(resolve, Math.min(left, WAIT_CAP_MS));
  });
}
