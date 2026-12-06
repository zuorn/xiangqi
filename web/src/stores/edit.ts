import { defineStore } from "pinia";

export type EditSide = "red" | "black";

/** 摆棋的初始局面（红在下、黑在上，与后端 rows 顺序一致） */
export const INIT_ROWS: string[] = [
  "rnbakabnr",
  "         ",
  " c     c ",
  "p p p p p",
  "         ",
  "         ",
  "P P P P P",
  " C     C ",
  "         ",
  "RNBAKABNR"
];

const EMPTY_ROW = "         ";
const RED_SLOTS = ["R", "N", "B", "A", "K", "C", "P"];
const BLACK_SLOTS = ["r", "n", "b", "a", "k", "c", "p"];

/** 每方各类棋子的固定枚数：帥/將 1、仕/士 2、相/象 2、馬 2、車 2、炮 2、兵/卒 5 */
const PIECE_LIMIT: Record<string, number> = { k: 1, a: 2, b: 2, n: 2, r: 2, c: 2, p: 5 };

function pieceLimit(ch: string): number {
  return PIECE_LIMIT[ch.toLowerCase()] ?? 0;
}

function isPiece(ch: string): boolean {
  return ch !== " " && ch !== "";
}

function cleanRows(rows: string[]): string[] {
  const out: string[] = [];
  for (let y = 0; y < 10; y++) {
    const row = (rows[y] ?? "").slice(0, 9);
    out.push(row.padEnd(9, " "));
  }
  return out;
}

/** 摆好的棋盘 → FEN（红先为 w，黑先为 b），后端按同一套字母解析 */
function rowsToFen(rows: string[], redGo: boolean): string {
  const board = rows
    .map((row) => {
      let out = "";
      let empty = 0;
      for (const ch of row) {
        if (!isPiece(ch)) {
          empty += 1;
          continue;
        }
        if (empty) {
          out += String(empty);
          empty = 0;
        }
        out += ch;
      }
      if (empty) out += String(empty);
      return out || "9";
    })
    .join("/");
  return `${board} ${redGo ? "w" : "b"} - - 0 1`;
}

export const useEditStore = defineStore("edit", {
  state: () => ({
    /** 是否处于摆棋（编辑）模式 */
    active: false,
    /** 正在编辑的 10 行棋盘；每行 9 个字符，空格为空，大小写区分红黑 */
    rows: [] as string[],
    /** 轮到谁走 */
    turn: "red" as EditSide,
    /** 棋子盒里当前拿起的棋子（下次点棋盘就放这颗）；null 表示空手 */
    brush: null as string | null,
    /** 摆棋过程中的提示 / 报错 */
    notice: ""
  }),
  getters: {
    redSlots: () => RED_SLOTS,
    blackSlots: () => BLACK_SLOTS,
    fen(state): string {
      return rowsToFen(state.rows, state.turn === "red");
    },
    /** 棋盘上的将/帅是否齐全（各且仅一枚） */
    kingsOk(state): boolean {
      const flat = state.rows.join("");
      let red = 0;
      let black = 0;
      for (const ch of flat) {
        if (ch === "K") red += 1;
        if (ch === "k") black += 1;
      }
      return red === 1 && black === 1;
    },
    /** 棋盘上某类棋子还差几枚摆满（摆满为 0） */
    remainOf(state) {
      const flat = state.rows.join("");
      return (ch: string) => {
        let n = 0;
        for (const c of flat) if (c === ch) n += 1;
        return Math.max(0, pieceLimit(ch) - n);
      };
    },
    /** 某类棋子的固定枚数是否已经全部摆上棋盘（摆满了棋子盒里那颗就置灰、不再可选） */
    exhausted(state) {
      const flat = state.rows.join("");
      return (ch: string) => {
        let n = 0;
        for (const c of flat) if (c === ch) n += 1;
        return n >= pieceLimit(ch);
      };
    }
  },
  actions: {
    /** 从当前局面进入摆棋：带上棋盘与行棋方，空棋盘则用初始局面 */
    start(rows: string[] | undefined, redGo: boolean) {
      const base = rows && rows.length === 10 ? rows : INIT_ROWS;
      this.rows = cleanRows(base);
      this.turn = redGo ? "red" : "black";
      this.brush = null;
      this.notice = "";
      this.active = true;
    },
    cancel() {
      this.active = false;
      this.brush = null;
      this.notice = "";
    },
    resetInitial() {
      this.rows = cleanRows(INIT_ROWS);
      this.turn = "red";
      this.brush = null;
      this.notice = "";
    },
    clearAll() {
      this.rows = Array.from({ length: 10 }, () => EMPTY_ROW);
      this.brush = null;
      this.notice = "";
    },
    /** 切换先手：只换轮到谁走，棋盘上的棋子一颗都不动 */
    toggleTurn() {
      this.turn = this.turn === "red" ? "black" : "red";
      this.notice = "";
    },
    /** 旋转棋盘：整个局面转 180° */
    rotate() {
      this.rows = this.rows
        .slice()
        .reverse()
        .map((row) => [...row].reverse().join(""));
      this.notice = "";
    },
    /** 左右翻转：局面左右镜像 */
    mirror() {
      this.rows = this.rows.map((row) => [...row].reverse().join(""));
      this.notice = "";
    },
    setTurn(side: EditSide) {
      this.turn = side;
    },
    /** 拿起 / 放下棋子盒里的棋子（摆满的那一类不再可选） */
    selectBrush(ch: string) {
      if (this.exhausted(ch)) return;
      this.brush = this.brush === ch ? null : ch;
    },
    setCell(x: number, y: number, ch: string) {
      if (y < 0 || y > 9 || x < 0 || x > 8) return;
      const row = this.rows[y] ?? EMPTY_ROW;
      this.rows[y] = `${row.slice(0, x)}${ch}${row.slice(x + 1)}`.slice(0, 9);
    },
    pieceAt(x: number, y: number): string {
      return this.rows[y]?.charAt(x) ?? " ";
    },
    /**
     * 点棋盘：
     * - 手里有子 → 直接放上去（覆盖原位置）；
     * - 空手点到棋子 → 把这颗子拿起来（棋盘上清掉，变成手里的子），方便挪位；
     * - 空手点到空位 → 什么都不做。
     */
    clickCell(x: number, y: number) {
      const ch = this.pieceAt(x, y);
      if (this.brush) {
        const brush = this.brush;
        this.setCell(x, y, brush);
        // 一类棋子摆满固定枚数后就收起手里的子，避免多摆（盒子里的那颗同时置灰）
        if (this.exhausted(brush)) this.brush = null;
        this.notice = "";
        return;
      }
      if (isPiece(ch)) {
        this.setCell(x, y, " ");
        this.brush = ch;
      }
    },
    /** 右键：直接把这一格的棋子拿走 */
    removeCell(x: number, y: number) {
      if (isPiece(this.pieceAt(x, y))) {
        this.setCell(x, y, " ");
      }
    },
    /** 拖拽落子：棋子直接落到格子上（覆盖原位置），手里不再留子 */
    dropPiece(x: number, y: number, ch: string) {
      if (!isPiece(ch)) return;
      this.setCell(x, y, ch);
      this.brush = null;
      this.notice = "";
    }
  }
});
