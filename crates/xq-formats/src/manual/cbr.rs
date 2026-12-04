//! CBR（象棋桥）棋谱写出，语义与 Java `CbrChessManualImpl` 一致。
//!
//! 本模块只做**导出**：把当前对局编码为 CBR 二进制。读回解析暂未实现。

use std::path::Path;

use super::{ChessManual, ManualRecord};

const DEFAULT_FEN: &str =
  "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";

const POSITION_OFFSET: usize = 2112;
const NODE_OFFSET: usize = POSITION_OFFSET + 102;

/// CBR 文件头标识："CCBridge Record"。
const CBR_HEADER: [u8; 15] = [
  0x43, 0x43, 0x42, 0x72, 0x69, 0x64, 0x67, 0x65, 0x20, 0x52, 0x65, 0x63, 0x6F, 0x72, 0x64,
];

/// FEN 字符 → 棋子标识（与 Java `F2N` 一致）。
fn fen_to_code(piece: char) -> Option<u8> {
  Some(match piece {
    'R' => 17,
    'N' | 'H' => 18,
    'B' | 'E' => 19,
    'A' => 20,
    'K' => 21,
    'C' => 22,
    'P' => 23,
    'r' => 33,
    'n' | 'h' => 34,
    'b' | 'e' => 35,
    'a' => 36,
    'k' => 37,
    'c' => 38,
    'p' => 39,
    _ => return None,
  })
}

/// ICCS 坐标 → 棋盘索引（a9=0 … i0=89），与 Java `I2B` 一致。
fn i2b(pos: &str) -> Option<u8> {
  let b: Vec<char> = pos.chars().collect();
  if b.len() != 2 {
    return None;
  }
  let file = (b[0] as u8).wrapping_sub(b'a');
  let rank = (b[1] as u8).wrapping_sub(b'0');
  if file > 8 || rank > 9 {
    return None;
  }
  Some((rank * 9 + file) as u8)
}

/// 固定字段使用 UTF-16LE，可填满字段，但不截断代理对。
fn write_string(buf: &mut [u8], offset: usize, text: Option<&str>, field_size: usize) {
  let Some(text) = text.filter(|s| !s.is_empty()) else {
    return;
  };
  let max = field_size / 2;
  let mut units: Vec<u16> = text.encode_utf16().collect();
  if units.len() > max {
    units.truncate(max);
  }
  let bytes: Vec<u8> = units.iter().flat_map(|u| u.to_le_bytes()).collect();
  let len = bytes.len().min(field_size);
  buf[offset..offset + len].copy_from_slice(&bytes[..len]);
}

/// 按 FEN 原始方向展开；CBR 使用 a9→i0 的 90 格棋盘，空格编码为 0。
fn fill_initial_position(header: &mut [u8], placement: &str) -> Result<(), String> {
  let rows: Vec<&str> = placement.split('/').collect();
  if rows.len() != 10 {
    return Err("invalid_cbr_position".into());
  }
  for (row, line) in rows.iter().enumerate() {
    let mut col = 0usize;
    for raw in line.chars() {
      if raw.is_ascii_digit() {
        col += (raw as u8 - b'0') as usize;
      } else {
        let code = fen_to_code(raw).ok_or("invalid_cbr_position")?;
        if col >= 9 {
          return Err("invalid_cbr_position".into());
        }
        header[POSITION_OFFSET + 8 + row * 9 + col] = code;
        col += 1;
      }
    }
    if col != 9 {
      return Err("invalid_cbr_position".into());
    }
  }
  Ok(())
}

/// 深度优先写出全部变着；位 0 表示无后续，位 1 表示有同级变着，位 2 表示有注释。
fn write_node(out: &mut Vec<u8>, record: &ManualRecord, root: bool, has_sibling: bool) {
  let (from, to) = if root {
    (0u8, 0u8)
  } else {
    let Some(mv) = record.mv.as_deref() else {
      return;
    };
    let Some(from) = i2b(&mv[0..2]) else {
      return;
    };
    let Some(to) = i2b(&mv[2..4]) else {
      return;
    };
    (from, to)
  };

  let children = &record.children;
  let comment = record.remark.as_deref().unwrap_or("");
  let comment_bytes: Vec<u8> = if comment.is_empty() {
    Vec::new()
  } else {
    comment
      .encode_utf16()
      .flat_map(|u| u.to_le_bytes())
      .collect()
  };

  let flags = (children.is_empty() as u8)
    | ((has_sibling as u8) << 1)
    | ((!comment_bytes.is_empty() as u8) << 2);
  out.push(flags);
  out.push(0);
  out.push(from);
  out.push(to);

  if !comment_bytes.is_empty() {
    let length = comment_bytes.len() as i32;
    for i in 0..4 {
      out.push((length >> (i * 8)) as u8);
    }
    out.extend_from_slice(&comment_bytes);
  }

  for (i, child) in children.iter().enumerate() {
    write_node(out, child, false, i < children.len() - 1);
  }
}

/// 把棋谱编码为 CBR 字节流。
pub fn encode_cbr(cm: &ChessManual) -> Result<Vec<u8>, String> {
  let mut header = vec![0u8; NODE_OFFSET];
  header[..CBR_HEADER.len()].copy_from_slice(&CBR_HEADER);
  header[19] = 2;
  for b in header.iter_mut().skip(2210) {
    *b = 0xFF;
  }

  write_string(&mut header, 180, cm.name.as_deref(), 128);
  write_string(&mut header, 884, cm.date.as_deref(), 64);
  write_string(&mut header, 948, cm.city.as_deref(), 64);
  write_string(&mut header, 1076, cm.red.as_deref(), 64);
  write_string(&mut header, 1300, cm.black.as_deref(), 64);

  let fen = if cm.fen.trim().is_empty() { DEFAULT_FEN } else { &cm.fen };
  let fields: Vec<&str> = fen.trim().split_whitespace().collect();
  fill_initial_position(&mut header, fields[0])?;
  header[POSITION_OFFSET] = if fields.get(1) == Some(&"b") { 2 } else { 1 };

  let full_move = fields
    .get(5)
    .and_then(|s| s.parse::<i32>().ok())
    .unwrap_or(1)
    .clamp(0, 0xFFFF);
  header[POSITION_OFFSET + 4] = full_move as u8;
  header[POSITION_OFFSET + 5] = (full_move >> 8) as u8;

  let mut out = header;
  write_node(&mut out, &cm.head, true, false);
  Ok(out)
}

/// 保存 CBR 棋谱到文件。
pub fn save_cbr(cm: &ChessManual, path: &Path) -> Result<(), String> {
  let bytes = encode_cbr(cm)?;
  std::fs::write(path, bytes).map_err(|e| e.to_string())
}

/// 棋子标识 → FEN 字符（与 Java `N2F` 一致）。
const N2F: [char; 40] = [
  '*', '*', '*', '*', '*', '*', '*', '*', '*', '*',
  '*', '*', '*', '*', '*', '*', '*', 'R', 'N', 'B',
  'A', 'K', 'C', 'P', '*', '*', '*', '*', '*', '*',
  '*', '*', '*', 'r', 'n', 'b', 'a', 'k', 'c', 'p',
];

/// 棋盘索引（a9=0 … i0=89）→ ICCS 坐标，与 Java `B2I` 一致。
fn b2i(idx: usize) -> Option<&'static str> {
  const B2I: [&str; 90] = [
    "a9","b9","c9","d9","e9","f9","g9","h9","i9",
    "a8","b8","c8","d8","e8","f8","g8","h8","i8",
    "a7","b7","c7","d7","e7","f7","g7","h7","i7",
    "a6","b6","c6","d6","e6","f6","g6","h6","i6",
    "a5","b5","c5","d5","e5","f5","g5","h5","i5",
    "a4","b4","c4","d4","e4","f4","g4","h4","i4",
    "a3","b3","c3","d3","e3","f3","g3","h3","i3",
    "a2","b2","c2","d2","e2","f2","g2","h2","i2",
    "a1","b1","c1","d1","e1","f1","g1","h1","i1",
    "a0","b0","c0","d0","e0","f0","g0","h0","i0",
  ];
  B2I.get(idx).copied()
}

/// 读取 UTF-16LE 固定字段，遇 `00 00` 终止。
fn read_str_cbr(buf: &[u8], start: usize, length: usize) -> String {
  let mut out = String::new();
  let mut i = 0;
  while i + 1 < length && start + i + 1 < buf.len() {
    let low = buf[start + i];
    let high = buf[start + i + 1];
    if low == 0 && high == 0 {
      break;
    }
    out.push(char::from_u32(((high as u32) << 8) | low as u32).unwrap_or('�'));
    i += 2;
  }
  out
}

/// 版本 1 着法坐标翻转（与 Java `flipMove` 一致）。
fn flip_move(raw: &str) -> String {
  let b: Vec<char> = raw.chars().collect();
  if b.len() != 4 {
    return raw.to_string();
  }
  let fx = (b'i' - b'a').saturating_sub(b[0] as u8 - b'a');
  let fy = (b'9' - b'0').saturating_sub(b[1] as u8 - b'0');
  let tx = (b'i' - b'a').saturating_sub(b[2] as u8 - b'a');
  let ty = (b'9' - b'0').saturating_sub(b[3] as u8 - b'0');
  format!("{}{}{}{}", (b'a' + fx) as char, fy, (b'a' + tx) as char, ty)
}

/// 解析 CBR 文件为棋谱树（主链 + 变着）。
pub fn read_cbr(path: &Path) -> Result<ChessManual, String> {
  let buffer = std::fs::read(path).map_err(|e| e.to_string())?;
  if buffer.len() < 20 || &buffer[..15] != CBR_HEADER {
    return Err("invalid_cbr".into());
  }
  let ver = buffer[19];
  if ver < 1 || ver > 2 {
    let cm = ChessManual::new(DEFAULT_FEN);
    return Ok(cm);
  }

  let mut cm = ChessManual::new("");
  if ver == 1 {
    cm.name = Some(read_str_cbr(&buffer, 52, 128));
    cm.date = Some(read_str_cbr(&buffer, 756, 64));
    cm.city = Some(read_str_cbr(&buffer, 820, 64));
    cm.red = Some(read_str_cbr(&buffer, 948, 64));
    cm.black = Some(read_str_cbr(&buffer, 1172, 64));
  } else {
    cm.name = Some(read_str_cbr(&buffer, 180, 128));
    cm.date = Some(read_str_cbr(&buffer, 884, 64));
    cm.city = Some(read_str_cbr(&buffer, 948, 64));
    cm.red = Some(read_str_cbr(&buffer, 1076, 64));
    cm.black = Some(read_str_cbr(&buffer, 1300, 64));
  }

  let offset = if ver == 1 { 1856 } else { POSITION_OFFSET };
  if buffer.len() <= offset + 102 {
    cm.fen = DEFAULT_FEN.to_string();
    return Ok(cm);
  }

  // 90 格棋盘
  let mut board = ['*'; 90];
  for i in 0..90 {
    let code = buffer[offset + 8 + i];
    board[i] = N2F.get(code as usize).copied().unwrap_or('*');
  }

  // 拼 FEN
  let mut fen = String::new();
  for row in 0..10 {
    let mut empty = 0;
    for col in 0..9 {
      let c = board[row * 9 + col];
      if c == '*' || c == ' ' {
        empty += 1;
      } else {
        if empty > 0 { fen.push_str(&empty.to_string()); empty = 0; }
        fen.push(c);
      }
    }
    if empty > 0 { fen.push_str(&empty.to_string()); }
    if row < 9 { fen.push('/'); }
  }
  let side = buffer[offset];
  let active = if side == 2 { "b" } else { "w" };
  let step_count = ((buffer[offset + 5] & 0xFF) as i32) << 8 | (buffer[offset + 4] & 0xFF) as i32;
  fen.push_str(&format!(" {active} - - 0 {step_count}"));
  cm.fen = fen;

  // 节点树
  let mut change_stack: Vec<ManualRecord> = Vec::new();
  let mut parent_id = 0i32;
  let mut parent_children: &mut Vec<ManualRecord> = &mut cm.head.children;
  let mut pos = offset + 102;
  let mut id = 0i32;
  let mut has_root_comment = false;

  while pos + 3 < buffer.len() {
    let sig = buffer[pos];
    let src = buffer[pos + 2];
    let dst = buffer[pos + 3];
    if sig > 7 || (src == dst && has_root_comment) {
      break;
    }
    let has_next = (sig & 1) == 0;
    let has_change = (sig & 2) != 0;
    let has_comment = (sig & 4) != 0;
    let mut next_offset = 4usize;
    let mut comment = String::new();
    if has_comment {
      let mut comment_len = 0i32;
      for i in 0..4 {
        comment_len += (buffer[pos + 4 + i] as i32) << (8 * i);
      }
      if comment_len > 0 && pos + 8 + comment_len as usize <= buffer.len() {
        comment = read_str_cbr(&buffer, pos + 8, comment_len as usize);
      }
      next_offset = comment_len as usize + 8;
    }

    if src == dst {
      cm.head.remark = Some(comment);
      has_root_comment = true;
      if !has_next { break; }
      pos += next_offset;
      continue;
    }

    let mv = if ver == 1 {
      let from_file = (src / 16 + 97) as char;
      let from_rank = src % 16;
      let to_file = (dst / 16 + 97) as char;
      let to_rank = dst % 16;
      flip_move(&format!("{from_file}{from_rank}{to_file}{to_rank}"))
    } else {
      let from = b2i(src as usize).unwrap_or("a0").to_string();
      let to = b2i(dst as usize).unwrap_or("a0").to_string();
      format!("{from}{to}")
    };

    id += 1;
    let mut rec = ManualRecord::new(id, Some(&mv), Some(""));
    if !comment.is_empty() { rec.remark = Some(comment); }
    parent_children.push(rec);

    if has_next {
      if has_change {
        change_stack.push(ManualRecord { id: parent_id, ..Default::default() });
      }
      parent_id = id;
      let child_idx = parent_children.len() - 1;
      parent_children = &mut parent_children[child_idx].children;
    } else if !has_change {
      if let Some(back) = change_stack.pop() {
        parent_id = back.id;
        parent_children = &mut cm.head.children;
        let mut cur = 0usize;
        let mut target = back.id;
        while target > 0 {
          let next = parent_children[cur].id;
          if next == target { target = 0; } else { cur += 1; }
        }
        parent_children = &mut parent_children[cur].children;
      }
    }
    pos += next_offset;
  }
  Ok(cm)
}
