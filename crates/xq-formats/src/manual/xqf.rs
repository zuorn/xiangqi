//! XQF（象棋演播室）棋谱写出，语义与 Java `XqfChessManualImpl` 一致。
//!
//! 本模块只做**导出**：把当前对局编码为 XQF 二进制。读回解析暂未实现，
//! 与 TODO 中「XQF/CBR/TXQ 读写」的读取部分分开推进。

use std::path::Path;

use encoding_rs::GBK;

use super::{ChessManual, ManualRecord};

/// 32 个棋子的 FEN 表示顺序：红方车马相士帅士相马车炮炮兵兵兵兵兵 + 黑方车马象士将士象马车炮炮卒卒卒卒卒。
const FEN_PIECES: &str = "RNBAKABNRCCPPPPPrnbakabnrccppppp";

const DEFAULT_FEN: &str =
  "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";

const HEADER_SIZE: usize = 1024;
const COMMENT_LENGTH_KEY: i32 = 767;

/// 读取 XQF 字符串字段（GBK，首字节长度）。
fn read_string(buf: &[u8], offset: usize, max_length: usize) -> String {
  let Some(&len) = buf.get(offset) else { return String::new() };
  let len = len as usize;
  if len == 0 || len > max_length - 1 {
    return String::new();
  }
  let end = (offset + 1 + len).min(buf.len());
  let raw = &buf[offset + 1..end];
  GBK.decode(raw).0.into_owned()
}

struct XqfKey {
  f32: [i32; 32],
  xy_p: i32,
  xy_f: i32,
  xy_t: i32,
  rmk: i32,
}

fn calculate_key(version: u8, mask: u8, key_or: [u8; 4], key_sum: u8, xy_p: u8, xy_f: u8, xy_t: u8) -> XqfKey {
  if version <= 10 {
    return XqfKey { f32: [0; 32], xy_p: 0, xy_f: 0, xy_t: 0, rmk: 0 };
  }
  let xy_p = (((xy_p as i32).pow(2) * 54 + 221) * xy_p as i32) & 0xFF;
  let xy_f = (((xy_f as i32).pow(2) * 54 + 221) * xy_p) & 0xFF;
  let xy_t = (((xy_t as i32).pow(2) * 54 + 221) * xy_f) & 0xFF;
  let rmk = (((key_sum as i32 * 256 + xy_p) % 32000) + 767) & 0xFFFF;

  let fkey = [
    (key_sum as i32 & mask as i32) | (key_or[0] as i32 & 0xFF),
    (xy_p & mask as i32) | (key_or[1] as i32 & 0xFF),
    (xy_f & mask as i32) | (key_or[2] as i32 & 0xFF),
    (xy_t & mask as i32) | (key_or[3] as i32 & 0xFF),
  ];
  let seed = "[(C) Copyright Mr. Dong Shiwei.]";
  let mut f32 = [0; 32];
  for (i, slot) in f32.iter_mut().enumerate() {
    *slot = fkey[i % 4] & seed.chars().nth(i).unwrap_or('\0') as i32;
  }
  XqfKey { f32, xy_p, xy_f, xy_t, rmk }
}

fn decode_xqf_fen(header: &[u8], key: &XqfKey, version: u8) -> String {
  let mut fen_array = ['*'; 90];
  for i in 0..32.min(header.len().saturating_sub(16)) {
    let (piece_key, piece_pos) = if version > 10 {
      let pk = (key.xy_p + i as i32 + 1) & 31;
      let pp = ((header[16 + i] & 0xFF) as i32 - key.xy_p) & 0xFF;
      (pk, pp)
    } else {
      (i as i32, (header[16 + i] & 0xFF) as i32)
    };
    if piece_pos < 90 {
      let x = piece_pos / 10;
      let y = 9 - piece_pos % 10;
      let index = (y * 9 + x) as usize;
      if index < 90 {
        fen_array[index] = FEN_PIECES.chars().nth((piece_key & 31) as usize).unwrap_or('*');
      }
    }
  }
  let mut fen = String::new();
  for row in 0..10 {
    let mut empty = 0;
    for col in 0..9 {
      let c = fen_array[row * 9 + col];
      if c == '*' {
        empty += 1;
      } else {
        if empty > 0 { fen.push_str(&empty.to_string()); empty = 0; }
        fen.push(c);
      }
    }
    if empty > 0 { fen.push_str(&empty.to_string()); }
    if row < 9 { fen.push('/'); }
  }
  let who_play = header.get(50).copied().unwrap_or(0);
  let step_no = header.get(48).copied().unwrap_or(0) as i32 * 256 + header.get(49).copied().unwrap_or(0) as i32;
  fen.push_str(if who_play == 1 { " b - - 0 " } else { " w - - 0 " });
  fen.push_str(&(if step_no > 0 { step_no >> 1 } else { 1 }).to_string());
  fen
}

fn convert_to_iccs(from: i32, to: i32) -> String {
  let fx = (from / 10).clamp(0, 8);
  let fy = (from % 10).clamp(0, 9);
  let tx = (to / 10).clamp(0, 8);
  let ty = (to % 10).clamp(0, 9);
  format!("{}{}{}{}", (b'a' + fx as u8) as char, fy, (b'a' + tx as u8) as char, ty)
}

fn read_int32(data: &[u8], offset: usize) -> i32 {
  if offset + 4 > data.len() { return 0; }
  (data[offset] as i32) | ((data[offset+1] as i32) << 8) | ((data[offset+2] as i32) << 16) | ((data[offset+3] as i32) << 24)
}

/// 解析 XQF 文件为棋谱树（主链 + 变着）。
pub fn read_xqf(path: &Path) -> Result<ChessManual, String> {
  let buffer = std::fs::read(path).map_err(|e| e.to_string())?;
  if buffer.len() < 2 || &buffer[..2] != b"XQ" {
    return Err("invalid_xqf".into());
  }
  let version = buffer[2];
  let mask = buffer[3];
  let key_or = [buffer[8], buffer[9], buffer[10], buffer[11]];
  let key_sum = buffer[12];
  let xy_p = buffer[13];
  let xy_f = buffer[14];
  let xy_t = buffer[15];
  let key = calculate_key(version, mask, key_or, key_sum, xy_p, xy_f, xy_t);

  let mut cm = ChessManual::new("");
  cm.name = Some(read_string(&buffer, 80, 128));
  cm.date = Some(read_string(&buffer, 272, 16));
  cm.city = Some(read_string(&buffer, 288, 16));
  cm.red = Some(read_string(&buffer, 304, 16));
  cm.black = Some(read_string(&buffer, 320, 16));
  cm.fen = decode_xqf_fen(&buffer, &key, version);

  // 解密节点数据
  let data = if buffer.len() > HEADER_SIZE {
    let raw = &buffer[HEADER_SIZE..];
    if version > 10 {
      raw.iter().enumerate().map(|(i, b)| ((((b & 0xFF) as i32) - key.f32[i % 32]) & 0xFF) as u8).collect::<Vec<u8>>()
    } else {
      raw.to_vec()
    }
  } else {
    Vec::new()
  };

  let mut change_stack: Vec<ManualRecord> = Vec::new();
  let mut parent_id = 0i32;
  let mut parent_children: &mut Vec<ManualRecord> = &mut cm.head.children;
  let mut pos = 0usize;
  let mut id = 0i32;
  while pos < data.len() {
    let has_next;
    let has_change;
    let mut comment_len = 0i32;
    let mut next_offset = 4usize;
    if version > 10 {
      has_next = (data[pos + 2] & 0x80) != 0;
      has_change = (data[pos + 2] & 0x40) != 0;
      if (data[pos + 2] & 0x20) != 0 {
        if data.len() - pos < 8 { break; }
        comment_len = read_int32(&data, pos + 4) - key.rmk;
        if comment_len < 0 { comment_len = 0; }
        next_offset = comment_len as usize + 8;
      }
    } else {
      has_next = (data[pos + 2] & 0xF0) != 0;
      has_change = (data[pos + 2] & 0x0F) != 0;
      comment_len = read_int32(&data, pos + 4);
      next_offset = comment_len as usize + 8;
    }
    let mut comment = String::new();
    if comment_len > 0 && pos + 8 + comment_len as usize <= data.len() {
      let raw = &data[pos + 8..pos + 8 + comment_len as usize];
      comment = GBK.decode(raw).0.into_owned();
    }

    // 根节点注释（首个空着法）
    if pos == 0 {
      if !comment.is_empty() { cm.head.remark = Some(comment); }
      if !has_next { break; }
      pos += next_offset;
      continue;
    }

    let pf = ((data[pos] & 0xFF) as i32 - 24 - key.xy_f) & 0xFF;
    let pt = ((data[pos + 1] & 0xFF) as i32 - 32 - key.xy_t) & 0xFF;
    let mv = convert_to_iccs(pf, pt);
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
        // 回退到父节点：重新定位其子列表。
        parent_children = &mut cm.head.children;
        let mut cur = 0usize;
        let mut target = back.id;
        while target > 0 {
          let next = parent_children[cur].id;
          if next == target {
            target = 0;
          } else {
            cur += 1;
          }
        }
        parent_children = &mut parent_children[cur].children;
      }
    }
    pos += next_offset;
  }
  Ok(cm)
}

/// 保存 XQF 棋谱到文件。
pub fn save_xqf(cm: &ChessManual, path: &Path) -> Result<(), String> {
  let bytes = encode_xqf(cm)?;
  std::fs::write(path, bytes).map_err(|e| e.to_string())
}

/// 把文本按 GBK 写入固定字段：首字节为长度，内容紧跟；溢出不截断双字节字符。
fn write_string(buf: &mut [u8], offset: usize, text: Option<&str>, field_size: usize) {
  let Some(text) = text.filter(|s| !s.is_empty()) else {
    return;
  };
  let (bytes, _, _) = GBK.encode(text);
  let max = field_size - 1;
  let len = bytes.len().min(max);
  buf[offset] = len as u8;
  buf[offset + 1..offset + 1 + len].copy_from_slice(&bytes[..len]);
}

/// 直接展开 FEN 布局，保留原始棋盘方向及缺子信息。
fn fill_initial_position(header: &mut [u8], placement: &str) -> Result<(), String> {
  let rows: Vec<&str> = placement.split('/').collect();
  if rows.len() != 10 {
    return Err("invalid_xqf_position".into());
  }
  let pieces: Vec<char> = FEN_PIECES.chars().collect();
  let mut positions = [90u8; 32];
  for (row, line) in rows.iter().enumerate() {
    let mut col = 0usize;
    for raw in line.chars() {
      if raw.is_ascii_digit() {
        col += (raw as u8 - b'0') as usize;
      } else {
        let piece = match raw {
          'H' => 'N',
          'h' => 'n',
          'E' => 'B',
          'e' => 'b',
          other => other,
        };
        let slot = pieces.iter().position(|&p| p == piece).ok_or("invalid_xqf_position")?;
        if col >= 9 {
          return Err("invalid_xqf_position".into());
        }
        positions[slot] = (col * 10 + 9 - row) as u8;
        col += 1;
      }
    }
    if col != 9 {
      return Err("invalid_xqf_position".into());
    }
  }
  // 新版布局槽位相对于棋子顺序偏移 XYp+1，此处 XYp=0。
  for i in 0..32 {
    header[16 + i] = positions[(i + 1) & 31];
  }
  Ok(())
}

/// 深度优先写出全部变着；标记后续着法、同级变着和注释。
fn write_node(out: &mut Vec<u8>, record: &ManualRecord, root: bool, has_sibling: bool) {
  if root {
    out.push(b'X');
    out.push(b'Q');
  } else {
    let Some(mv) = record.mv.as_deref() else {
      return;
    };
    let b: Vec<char> = mv.chars().collect();
    if b.len() != 4 {
      return;
    }
    let from_x = (b[0] as u8).wrapping_sub(b'a');
    let from_y = (b[1] as u8).wrapping_sub(b'0');
    let to_x = (b[2] as u8).wrapping_sub(b'a');
    let to_y = (b[3] as u8).wrapping_sub(b'0');
    out.push(from_x * 10 + from_y + 24);
    out.push(to_x * 10 + to_y + 32);
  }

  let children = &record.children;
  let comment = record.remark.as_deref().unwrap_or("");
  let comment_bytes: Vec<u8> = if comment.is_empty() {
    Vec::new()
  } else {
    GBK.encode(comment).0.into()
  };

  let flags = (children.is_empty() as u8)
    | ((has_sibling as u8) << 1)
    | ((!comment_bytes.is_empty() as u8) << 2);
  out.push(flags);
  out.push(0);

  if !comment_bytes.is_empty() {
    let length = comment_bytes.len() as i32 + COMMENT_LENGTH_KEY;
    for i in 0..4 {
      out.push((length >> (i * 8)) as u8);
    }
    out.extend_from_slice(&comment_bytes);
  }

  for (i, child) in children.iter().enumerate() {
    write_node(out, child, false, i < children.len() - 1);
  }
}

/// 把棋谱编码为 XQF 字节流。
pub fn encode_xqf(cm: &ChessManual) -> Result<Vec<u8>, String> {
  let mut header = vec![0u8; HEADER_SIZE];
  header[0] = b'X';
  header[1] = b'Q';
  header[2] = 18;

  write_string(&mut header, 80, cm.name.as_deref(), 128);
  write_string(&mut header, 272, cm.date.as_deref(), 16);
  write_string(&mut header, 288, cm.city.as_deref(), 16);
  write_string(&mut header, 304, cm.red.as_deref(), 16);
  write_string(&mut header, 320, cm.black.as_deref(), 16);

  let fen = if cm.fen.trim().is_empty() { DEFAULT_FEN } else { &cm.fen };
  let fields: Vec<&str> = fen.trim().split_whitespace().collect();
  fill_initial_position(&mut header, fields[0])?;
  header[50] = if fields.get(1) == Some(&"b") { 1 } else { 0 };

  let mut out = header;
  let head = &cm.head;
  write_node(&mut out, head, true, false);
  Ok(out)
}

