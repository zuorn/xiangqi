/**
 * 记谱显示辅助。
 *
 * 引擎/棋谱内部的中文记谱沿用传统写法：红方用中文数字，黑方用全角数字（１-９）。
 * 界面统一按“都用汉字”显示，这里在全角数字、半角数字上做一次转换。
 */

const CN_DIGITS = ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

function digitIndex(ch: string): number {
  const code = ch.charCodeAt(0);
  if (code >= 0xff10 && code <= 0xff19) return code - 0xff10;
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  return -1;
}

/** 把着法里的数字（全角/半角）替换成中文数字，例如“马８进７” → “马八进七”。 */
export function toChineseNumerals(text: string): string {
  if (!text) return text;
  let out = "";
  for (const ch of text) {
    const n = digitIndex(ch);
    out += n >= 0 ? CN_DIGITS[n] : ch;
  }
  return out;
}
