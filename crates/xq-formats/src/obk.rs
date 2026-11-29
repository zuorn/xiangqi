//! 冰河 OBK 只读读取器，逐行移植 Java `openbook/reader/ObkReader.java`。
//!
//! 键按无符号 64 位比较（含 serial type 7 的 NaN 原始位）。仅接受封闭、
//! 未变化的数据库：非空 `-wal`/`-journal` 旁文件或可观察的文件变化会被拒绝。

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::SystemTime;

use xq_core::Grid;

use crate::{move_from_vmove, win_rate, zobrist, BookEntry};

const CACHE_PAGES: usize = 256;
const MAX_DEPTH: usize = 64;
const MAX_PAYLOAD: u64 = 64 * 1024 * 1024;
const MAGIC: &[u8; 16] = b"SQLite format 3\0";
const COLUMNS: [&str; 10] = [
    "id", "vkey", "vmove", "vscore", "vwin", "vdraw", "vlost", "vvalid", "vmemo", "vindex",
];

pub struct ObkBook {
    reader: ObkReader,
    name: String,
}

impl ObkBook {
    pub fn open(path: &Path) -> io::Result<Self> {
        let reader = ObkReader::open(path)?;
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        Ok(Self { reader, name })
    }

    pub fn source(&self) -> &str {
        &self.name
    }

    /// 对应 `BhOpenBook.get(char[][], boolean)`：常态键 + 左右镜像键。
    pub fn get(&mut self, grid: &Grid, red_go: bool) -> Vec<BookEntry> {
        let mut results = Vec::new();
        let key = zobrist::zobrist_key(grid, red_go, false);
        results.extend(self.collect(key, false));
        let key = zobrist::zobrist_key(grid, red_go, true);
        results.extend(self.collect(key, true));
        results
    }

    fn collect(&mut self, key: u64, left_right_swap: bool) -> Vec<BookEntry> {
        let entries = match self.reader.find(key) {
            Ok(entries) => entries,
            Err(e) => {
                eprintln!("OBK {}: {e}", self.name);
                return Vec::new();
            }
        };
        let name = &self.name;
        entries
            .into_iter()
            .filter(|e| e.valid == 1)
            .filter_map(|e| {
                let mv = move_from_vmove(e.mv, left_right_swap)?;
                Some(BookEntry {
                    mv,
                    score: e.score,
                    win_rate: win_rate(e.win, e.draw, e.lost),
                    win: e.win,
                    draw: e.draw,
                    lost: e.lost,
                    note: e.memo,
                    source: name.clone(),
                })
            })
            .collect()
    }
}

#[derive(Clone, Debug)]
pub struct ObkEntry {
    pub id: i64,
    pub key: u64,
    pub mv: i32,
    pub score: i32,
    pub win: i32,
    pub draw: i32,
    pub lost: i32,
    pub valid: i32,
    pub index: i32,
    pub memo: Option<String>,
}

#[derive(Clone, Copy, Debug)]
enum TextCharset {
    Utf8,
    Utf16Le,
    Utf16Be,
}

impl TextCharset {
    fn decode(self, bytes: &[u8]) -> String {
        match self {
            TextCharset::Utf8 => String::from_utf8_lossy(bytes).into_owned(),
            TextCharset::Utf16Le => decode_utf16(bytes, true),
            TextCharset::Utf16Be => decode_utf16(bytes, false),
        }
    }
}

fn decode_utf16(bytes: &[u8], little_endian: bool) -> String {
    let mut units = Vec::with_capacity(bytes.len() / 2);
    for chunk in bytes.chunks(2) {
        let unit = if chunk.len() == 2 {
            if little_endian {
                u16::from_le_bytes([chunk[0], chunk[1]])
            } else {
                u16::from_be_bytes([chunk[0], chunk[1]])
            }
        } else if little_endian {
            chunk[0] as u16
        } else {
            (chunk[0] as u16) << 8
        };
        units.push(unit);
    }
    String::from_utf16_lossy(&units)
}

fn error(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("OBK: {}", message.into()))
}

struct Value {
    serial: i64,
    bytes: Vec<u8>,
}

struct Page {
    number: u64,
    bytes: Arc<Vec<u8>>,
    typ: u8,
    count: usize,
    pointers: usize,
    usable_size: usize,
}

impl Page {
    fn new(number: u64, bytes: Arc<Vec<u8>>, usable_size: usize) -> io::Result<Self> {
        let header = if number == 1 { 100 } else { 0 };
        if bytes.len() < usable_size || header >= usable_size {
            return Err(error("truncated page"));
        }
        let typ = bytes[header];
        if !matches!(typ, 2 | 5 | 10 | 13) {
            return Err(error(format!("invalid b-tree page type {typ}")));
        }
        let count = u16_at(&bytes, header + 3) as usize;
        let pointers = header + if matches!(typ, 2 | 5) { 12 } else { 8 };
        if count > (usable_size - pointers) / 2 {
            return Err(error("invalid cell pointer count"));
        }
        Ok(Self {
            number,
            bytes,
            typ,
            count,
            pointers,
            usable_size,
        })
    }

    fn cell(&self, i: usize) -> io::Result<usize> {
        if i >= self.count {
            return Err(error("cell number out of range"));
        }
        let offset = u16_at(&self.bytes, self.pointers + i * 2) as usize;
        if offset < self.pointers + self.count * 2 || offset >= self.usable_size {
            return Err(error("cell offset out of range"));
        }
        Ok(offset)
    }

    fn child(&self, i: usize) -> io::Result<u64> {
        if !matches!(self.typ, 2 | 5) || i > self.count {
            return Err(error("invalid child pointer"));
        }
        if i == self.count {
            let header = if self.number == 1 { 100 } else { 0 };
            return Ok(u32_at(&self.bytes, header + 8));
        }
        let offset = self.cell(i)?;
        if offset > self.usable_size - 4 {
            return Err(error("truncated child pointer"));
        }
        Ok(u32_at(&self.bytes, offset))
    }
}

struct Cursor<'a> {
    bytes: &'a [u8],
    offset: usize,
    limit: usize,
}

impl<'a> Cursor<'a> {
    fn new(bytes: &'a [u8], offset: usize, limit: usize) -> io::Result<Self> {
        let cursor = Self {
            bytes,
            offset,
            limit,
        };
        cursor.require(0)?;
        Ok(cursor)
    }

    fn require(&self, n: usize) -> io::Result<()> {
        if self.offset > self.limit || self.limit > self.bytes.len() || self.limit - self.offset < n
        {
            return Err(error("truncated cell/record"));
        }
        Ok(())
    }

    fn varint(&mut self) -> io::Result<u64> {
        let mut value: u64 = 0;
        for i in 0..9 {
            self.require(1)?;
            let b = self.bytes[self.offset];
            self.offset += 1;
            if i == 8 {
                return Ok((value << 8) | b as u64);
            }
            value = (value << 7) | (b & 127) as u64;
            if b & 128 == 0 {
                return Ok(value);
            }
        }
        Err(error("invalid varint"))
    }
}

struct Payload {
    rowid: i64,
    bytes: Vec<u8>,
}

pub struct ObkReader {
    path: PathBuf,
    file: fs::File,
    initial_len: u64,
    initial_modified: Option<SystemTime>,
    initial_header: Vec<u8>,
    page_size: usize,
    usable_size: usize,
    page_count: u64,
    charset: TextCharset,
    cache: HashMap<u64, Arc<Vec<u8>>>,
    column_numbers: HashMap<String, usize>,
    table_root: u64,
    index_root: u64,
    closed: bool,
}

impl ObkReader {
    pub fn open(path: &Path) -> io::Result<Self> {
        let path = path.to_path_buf();
        check_sidecars(&path)?;
        let metadata = fs::metadata(&path)?;
        if !metadata.is_file() {
            return Err(error("source is not a regular file"));
        }
        let mut file = fs::File::open(&path)?;
        let initial_header = read_at_raw(&mut file, 0, 100)?;
        if &initial_header[..MAGIC.len()] != MAGIC {
            return Err(error("not a SQLite-format OBK database"));
        }
        let ps = u16_at(&initial_header, 16) as usize;
        let page_size = if ps == 1 { 65536 } else { ps };
        if !(512..=65536).contains(&page_size) || page_size & (page_size - 1) != 0 {
            return Err(error("invalid page size"));
        }
        let usable_size = page_size - initial_header[20] as usize;
        let read_version = initial_header[19];
        if usable_size < 480
            || !(1..=2).contains(&read_version)
            || initial_header[21] != 64
            || initial_header[22] != 32
            || initial_header[23] != 32
        {
            return Err(error("unsupported SQLite header"));
        }
        let length = metadata.len();
        if length < page_size as u64 || length % page_size as u64 != 0 {
            return Err(error("truncated database"));
        }
        let page_count = length / page_size as u64;
        if page_count > 0xFFFF_FFFE {
            return Err(error("invalid page count"));
        }
        let charset = match u32_at(&initial_header, 56) {
            1 => TextCharset::Utf8,
            2 => TextCharset::Utf16Le,
            3 => TextCharset::Utf16Be,
            other => return Err(error(format!("unsupported text encoding: {other}"))),
        };

        let mut reader = Self {
            path,
            file,
            initial_len: metadata.len(),
            initial_modified: metadata.modified().ok(),
            initial_header,
            page_size,
            usable_size,
            page_count,
            charset,
            cache: HashMap::new(),
            column_numbers: HashMap::new(),
            table_root: 0,
            index_root: 0,
            closed: false,
        };

        let mut schema = Vec::new();
        reader.scan_schema(1, 0, &mut schema)?;
        for row in &schema {
            if row.len() < 5 {
                return Err(error("invalid sqlite_schema record"));
            }
            let typ = reader.text(&row[0])?;
            let name = reader.text(&row[1])?;
            let table = reader.text(&row[2])?;
            if typ.eq_ignore_ascii_case("table") && name.eq_ignore_ascii_case("bhobk") {
                if reader.table_root != 0 {
                    return Err(error("duplicate bhobk table"));
                }
                reader.table_root = integer(&row[3])? as u64;
                let sql = reader.text(&row[4])?;
                reader.parse_columns(&sql)?;
            }
            if typ.eq_ignore_ascii_case("index") && table.eq_ignore_ascii_case("bhobk") {
                let sql = reader.text(&row[4])?;
                if let Some(column) = parse_index_sql(&sql) {
                    if column.eq_ignore_ascii_case("vkey") {
                        reader.index_root = integer(&row[3])? as u64;
                    }
                }
            }
        }
        if reader.table_root == 0 || reader.index_root == 0 {
            return Err(error("bhobk or a plain ascending vkey index is missing"));
        }
        reader.check_page_number(reader.table_root)?;
        reader.check_page_number(reader.index_root)?;
        let table_type = reader.page(reader.table_root)?.typ;
        let index_type = reader.page(reader.index_root)?.typ;
        if table_type != 5 && table_type != 13 {
            return Err(error("unsupported bhobk table b-tree"));
        }
        if index_type != 2 && index_type != 10 {
            return Err(error("unsupported vkey index b-tree"));
        }
        reader.check_unchanged()?;
        Ok(reader)
    }

    /// 返回该键的全部行（包括 vvalid != 1）。
    pub fn find(&mut self, key: u64) -> io::Result<Vec<ObkEntry>> {
        if self.closed {
            return Err(error("reader is closed"));
        }
        self.check_unchanged()?;
        let mut ids = Vec::new();
        self.find_index(self.index_root, key, &mut ids, 0)?;
        let vkey_column = *self
            .column_numbers
            .get("vkey")
            .ok_or_else(|| error("missing bhobk column vkey"))?;
        let memo_column = *self
            .column_numbers
            .get("vmemo")
            .ok_or_else(|| error("missing bhobk column vmemo"))?;
        let mut entries = Vec::with_capacity(ids.len());
        for id in ids {
            let row = self
                .find_table(self.table_root, id, 0)?
                .ok_or_else(|| error(format!("index references missing rowid {id}")))?;
            if value_key(&row[vkey_column])? != key {
                return Err(error(format!("index/table vkey mismatch at rowid {id}")));
            }
            let memo = &row[memo_column];
            if memo.serial != 0 && memo.serial < 12 {
                return Err(error(format!("invalid memo type at rowid {id}")));
            }
            let memo_text = if memo.serial == 0 {
                None
            } else {
                let charset = if memo.serial & 1 != 0 {
                    self.charset
                } else {
                    TextCharset::Utf8
                };
                Some(charset.decode(&memo.bytes))
            };
            entries.push(ObkEntry {
                id,
                key,
                mv: self.int_column(&row, "vmove")?,
                score: self.int_column(&row, "vscore")?,
                win: self.int_column(&row, "vwin")?,
                draw: self.int_column(&row, "vdraw")?,
                lost: self.int_column(&row, "vlost")?,
                valid: self.int_column(&row, "vvalid")?,
                index: self.int_column(&row, "vindex")?,
                memo: memo_text,
            });
        }
        self.check_unchanged()?;
        Ok(entries)
    }

    pub fn close(&mut self) {
        self.closed = true;
        self.cache.clear();
    }

    fn find_index(
        &mut self,
        page_number: u64,
        target: u64,
        ids: &mut Vec<i64>,
        depth: usize,
    ) -> io::Result<()> {
        check_depth(depth)?;
        let page = self.page(page_number)?;
        if page.typ != 2 && page.typ != 10 {
            return Err(error("unexpected index page type"));
        }
        let (mut lo, mut hi) = (0usize, page.count);
        while lo < hi {
            let mid = (lo + hi) / 2;
            let entry = self.index_entry(&page, mid)?;
            if value_key(&entry[0])? < target {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        if page.typ == 2 {
            self.find_index(page.child(lo)?, target, ids, depth + 1)?;
        }
        for i in lo..page.count {
            let entry = self.index_entry(&page, i)?;
            if value_key(&entry[0])? != target {
                break;
            }
            ids.push(integer(&entry[1])?);
            if page.typ == 2 {
                self.find_index(page.child(i + 1)?, target, ids, depth + 1)?;
            }
        }
        Ok(())
    }

    fn index_entry(&mut self, page: &Page, i: usize) -> io::Result<Vec<Value>> {
        let offset = page.cell(i)? + if page.typ == 2 { 4 } else { 0 };
        let payload = self.payload(page, offset, true)?;
        let values = record(&payload.bytes)?;
        if values.len() != 2 {
            return Err(error("vkey index must contain exactly key and rowid"));
        }
        Ok(values)
    }

    fn find_table(&mut self, page_number: u64, rowid: i64, depth: usize) -> io::Result<Option<Vec<Value>>> {
        check_depth(depth)?;
        let page = self.page(page_number)?;
        if page.typ != 5 && page.typ != 13 {
            return Err(error("unexpected table page type"));
        }
        let (mut lo, mut hi) = (0usize, page.count);
        while lo < hi {
            let mid = (lo + hi) / 2;
            let cell = page.cell(mid)?;
            let mut cursor = Cursor::new(
                &page.bytes,
                cell + if page.typ == 5 { 4 } else { 0 },
                self.usable_size,
            )?;
            if page.typ == 13 {
                cursor.varint()?;
            }
            let id = cursor.varint()? as i64;
            if id < rowid {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        if page.typ == 5 {
            return self.find_table(page.child(lo)?, rowid, depth + 1);
        }
        if lo == page.count {
            return Ok(None);
        }
        let payload = self.payload(&page, page.cell(lo)?, false)?;
        if payload.rowid != rowid {
            return Ok(None);
        }
        let result = record(&payload.bytes)?;
        if result.len() < self.column_numbers.len() {
            return Err(error("bhobk row has missing fields"));
        }
        Ok(Some(result))
    }

    fn scan_schema(
        &mut self,
        page_number: u64,
        depth: usize,
        rows: &mut Vec<Vec<Value>>,
    ) -> io::Result<()> {
        check_depth(depth)?;
        let page = self.page(page_number)?;
        if page.typ != 5 && page.typ != 13 {
            return Err(error("unexpected schema page type"));
        }
        for i in 0..page.count {
            if page.typ == 5 {
                self.scan_schema(page.child(i)?, depth + 1, rows)?;
            } else {
                if rows.len() >= 100_000 {
                    return Err(error("schema is too large"));
                }
                let payload = self.payload(&page, page.cell(i)?, false)?;
                rows.push(record(&payload.bytes)?);
            }
        }
        if page.typ == 5 {
            self.scan_schema(page.child(page.count)?, depth + 1, rows)?;
        }
        Ok(())
    }

    fn payload(&mut self, page: &Page, offset: usize, index: bool) -> io::Result<Payload> {
        let mut cursor = Cursor::new(&page.bytes, offset, self.usable_size)?;
        let size = cursor.varint()?;
        if size > MAX_PAYLOAD {
            return Err(error("record exceeds 64 MiB limit"));
        }
        let rowid = if index {
            0
        } else {
            cursor.varint()? as i64
        };
        let n = size as usize;
        let max_local = if index {
            ((self.usable_size - 12) * 64 / 255) - 23
        } else {
            self.usable_size - 35
        };
        let min_local = ((self.usable_size - 12) * 32 / 255) - 23;
        let mut local = n;
        if n > max_local {
            local = min_local + (n - min_local) % (self.usable_size - 4);
            if local > max_local {
                local = min_local;
            }
        }
        cursor.require(local + if local < n { 4 } else { 0 })?;
        let mut data = vec![0u8; n];
        data[..local].copy_from_slice(&page.bytes[cursor.offset..cursor.offset + local]);
        if local < n {
            let mut overflow = u32_at(&page.bytes, cursor.offset + local);
            let mut visited = HashSet::new();
            visited.insert(page.number);
            let mut written = local;
            while written < n {
                if !visited.insert(overflow) {
                    return Err(error("overflow page cycle"));
                }
                let next = self.read_page(overflow)?;
                let chunk = (n - written).min(self.usable_size - 4);
                data[written..written + chunk].copy_from_slice(&next[4..4 + chunk]);
                written += chunk;
                overflow = u32_at(&next, 0);
            }
            if overflow != 0 {
                return Err(error("overflow chain exceeds record size"));
            }
        }
        Ok(Payload {
            rowid,
            bytes: data,
        })
    }

    fn read_page(&mut self, number: u64) -> io::Result<Arc<Vec<u8>>> {
        self.check_page_number(number)?;
        if let Some(bytes) = self.cache.get(&number) {
            return Ok(bytes.clone());
        }
        let bytes = read_at_raw(
            &mut self.file,
            (number - 1) * self.page_size as u64,
            self.page_size,
        )?;
        if self.cache.len() >= CACHE_PAGES {
            self.cache.clear();
        }
        let bytes = Arc::new(bytes);
        self.cache.insert(number, bytes.clone());
        Ok(bytes)
    }

    fn page(&mut self, number: u64) -> io::Result<Page> {
        let bytes = self.read_page(number)?;
        Page::new(number, bytes, self.usable_size)
    }

    fn check_page_number(&self, number: u64) -> io::Result<()> {
        if number < 1 || number > self.page_count {
            return Err(error(format!("page number out of range: {number}")));
        }
        Ok(())
    }

    fn check_sidecars(&self) -> io::Result<()> {
        check_sidecars(&self.path)
    }

    fn check_unchanged(&mut self) -> io::Result<()> {
        self.check_sidecars()?;
        let metadata = fs::metadata(&self.path)?;
        let current_modified = metadata.modified().ok();
        if metadata.len() != self.initial_len
            || current_modified != self.initial_modified
            || read_at_raw(&mut self.file, 0, 100)? != self.initial_header
        {
            return Err(error("source database changed; close and reopen the reader"));
        }
        Ok(())
    }

    fn text(&self, value: &Value) -> io::Result<String> {
        if value.serial == 0 {
            return Ok(String::new());
        }
        if value.serial < 13 || value.serial & 1 == 0 {
            return Err(error("expected schema text"));
        }
        Ok(self.charset.decode(&value.bytes))
    }

    fn parse_columns(&mut self, sql: &str) -> io::Result<()> {
        let start = sql.find('(').ok_or_else(|| error("unsupported bhobk schema"))?;
        let end = match sql.rfind(')') {
            Some(end) if end >= start => end,
            _ => return Err(error("unsupported bhobk schema")),
        };
        if sql[end + 1..].to_uppercase().contains("WITHOUT") {
            return Err(error("unsupported bhobk schema"));
        }
        let definitions = split_definitions(&sql[start + 1..end])?;
        let mut number = 0usize;
        for definition in definitions {
            let (name, rest) =
                leading_name(&definition).ok_or_else(|| error("invalid bhobk column declaration"))?;
            let name = name.to_lowercase();
            if matches!(
                name.as_str(),
                "constraint" | "primary" | "unique" | "check" | "foreign"
            ) {
                continue;
            }
            if self.column_numbers.insert(name.clone(), number).is_some() {
                return Err(error("duplicate bhobk column"));
            }
            number += 1;
            if name == "id" && !is_id_primary_key(&rest) {
                return Err(error("bhobk.id must be an INTEGER PRIMARY KEY rowid alias"));
            }
        }
        for required in COLUMNS {
            if !self.column_numbers.contains_key(required) {
                return Err(error(format!("missing bhobk column {required}")));
            }
        }
        Ok(())
    }

    fn int_column(&self, row: &[Value], name: &str) -> io::Result<i32> {
        let index = *self
            .column_numbers
            .get(name)
            .ok_or_else(|| error(format!("missing bhobk column {name}")))?;
        let field = &row[index];
        let value = if field.serial == 0 {
            0
        } else {
            integer(field)?
        };
        if value < i32::MIN as i64 || value > i32::MAX as i64 {
            return Err(error(format!("{name} exceeds signed 32-bit range")));
        }
        Ok(value as i32)
    }
}

impl Drop for ObkReader {
    fn drop(&mut self) {
        self.close();
    }
}

fn check_depth(depth: usize) -> io::Result<()> {
    if depth >= MAX_DEPTH {
        return Err(error(
            "b-tree depth exceeds limit (possible page cycle)",
        ));
    }
    Ok(())
}

fn check_sidecars(path: &Path) -> io::Result<()> {
    for suffix in ["-wal", "-journal"] {
        let mut name = path
            .file_name()
            .map(|n| n.to_os_string())
            .unwrap_or_default();
        name.push(suffix);
        let sidecar = path.with_file_name(name);
        if let Ok(metadata) = fs::metadata(&sidecar) {
            if metadata.len() != 0 {
                return Err(error(format!(
                    "nonempty {suffix} sidecar; close/checkpoint the writing application first"
                )));
            }
        }
    }
    Ok(())
}

fn read_at_raw(file: &mut fs::File, position: u64, length: usize) -> io::Result<Vec<u8>> {
    file.seek(SeekFrom::Start(position))?;
    let mut bytes = vec![0u8; length];
    file.read_exact(&mut bytes)?;
    Ok(bytes)
}

fn record(bytes: &[u8]) -> io::Result<Vec<Value>> {
    let mut header = Cursor::new(bytes, 0, bytes.len())?;
    let header_size = header.varint()? as usize;
    if header_size < header.offset || header_size > bytes.len() {
        return Err(error("invalid record header size"));
    }
    header.limit = header_size;
    let mut types = Vec::new();
    while header.offset < header.limit {
        if types.len() >= 32768 {
            return Err(error("too many record fields"));
        }
        let serial = header.varint()? as i64;
        if serial < 0 || serial == 10 || serial == 11 {
            return Err(error("invalid record serial type"));
        }
        types.push(serial);
    }
    let mut offset = header_size;
    let mut values = Vec::with_capacity(types.len());
    for serial in types {
        let length: i64 = if serial == 0 || serial == 8 || serial == 9 {
            0
        } else if serial < 5 {
            serial
        } else if serial == 5 {
            6
        } else if serial < 8 {
            8
        } else {
            (serial - 12) / 2
        };
        if length < 0 || length > (bytes.len() - offset) as i64 {
            return Err(error("truncated record field"));
        }
        let end = offset + length as usize;
        values.push(Value {
            serial,
            bytes: bytes[offset..end].to_vec(),
        });
        offset = end;
    }
    if offset != bytes.len() {
        return Err(error("record has trailing bytes"));
    }
    Ok(values)
}

fn value_key(value: &Value) -> io::Result<u64> {
    if value.serial == 7 {
        return Ok(raw_bits(&value.bytes));
    }
    if (1..=6).contains(&value.serial) || value.serial == 8 || value.serial == 9 {
        let number = integer(value)?;
        if number < 0 {
            return Err(error("signed integer vkey is not a Binghe unsigned-key OBK"));
        }
        return Ok(number as u64);
    }
    Err(error(format!(
        "unsupported vkey storage type {}",
        value.serial
    )))
}

fn integer(value: &Value) -> io::Result<i64> {
    match value.serial {
        8 => Ok(0),
        9 => Ok(1),
        1..=6 => {
            let bits = raw_bits(&value.bytes);
            let shift = 64 - value.bytes.len() * 8;
            Ok(((bits << shift) as i64) >> shift)
        }
        _ => Err(error("expected integer field")),
    }
}

fn raw_bits(bytes: &[u8]) -> u64 {
    let mut value = 0u64;
    for &b in bytes {
        value = (value << 8) | b as u64;
    }
    value
}

fn u16_at(bytes: &[u8], at: usize) -> u16 {
    ((bytes[at] as u16) << 8) | bytes[at + 1] as u16
}

fn u32_at(bytes: &[u8], at: usize) -> u64 {
    ((u16_at(bytes, at) as u64) << 16) | u16_at(bytes, at + 2) as u64
}

fn split_definitions(body: &str) -> io::Result<Vec<String>> {
    let bytes = body.as_bytes();
    let mut parts = Vec::new();
    let mut start = 0usize;
    let mut depth = 0usize;
    let mut quote: Option<u8> = None;
    let mut i = 0usize;
    while i < bytes.len() {
        let ch = bytes[i];
        if let Some(q) = quote {
            if ch == q {
                if q != b']' && i + 1 < bytes.len() && bytes[i + 1] == ch {
                    i += 1;
                } else {
                    quote = None;
                }
            }
        } else if ch == b'[' {
            quote = Some(b']');
        } else if ch == b'\'' || ch == b'"' || ch == b'`' {
            quote = Some(ch);
        } else if ch == b'(' {
            depth += 1;
        } else if ch == b')' {
            depth = depth.saturating_sub(1);
        } else if ch == b',' && depth == 0 {
            parts.push(body[start..i].to_string());
            start = i + 1;
        }
        i += 1;
    }
    if quote.is_some() || depth != 0 {
        return Err(error("invalid schema quoting"));
    }
    parts.push(body[start..].to_string());
    Ok(parts)
}

fn leading_name(definition: &str) -> Option<(String, String)> {
    let bytes = definition.as_bytes();
    let mut i = 0;
    while i < bytes.len() && (bytes[i] as char).is_ascii_whitespace() {
        i += 1;
    }
    let first = *bytes.get(i)?;
    if matches!(first, b'"' | b'`') {
        let close = definition[i + 1..].find(first as char)? + i + 1;
        Some((definition[i + 1..close].to_string(), definition[close + 1..].to_string()))
    } else if first == b'[' {
        let close = definition[i + 1..].find(']')? + i + 1;
        Some((definition[i + 1..close].to_string(), definition[close + 1..].to_string()))
    } else if first.is_ascii_alphabetic() || first == b'_' {
        let mut end = i + 1;
        while end < bytes.len() && (bytes[end].is_ascii_alphanumeric() || bytes[end] == b'_') {
            end += 1;
        }
        Some((definition[i..end].to_string(), definition[end..].to_string()))
    } else {
        None
    }
}

fn is_id_primary_key(rest: &str) -> bool {
    let words: Vec<String> = rest
        .split_whitespace()
        .map(|w| w.to_ascii_uppercase())
        .collect();
    matches!(
        words.as_slice(),
        [a, b, c] if a.as_str() == "INTEGER" && b.as_str() == "PRIMARY" && c.as_str() == "KEY"
    ) || matches!(
        words.as_slice(),
        [a, b, c, d] if a.as_str() == "INTEGER"
            && b.as_str() == "PRIMARY"
            && c.as_str() == "KEY"
            && d.as_str() == "AUTOINCREMENT"
    )
}

/// 解析单列 vkey 普通索引的 SQL，返回列名；不匹配返回 None。
fn parse_index_sql(sql: &str) -> Option<String> {
    struct Scan<'a> {
        bytes: &'a [u8],
        pos: usize,
    }
    impl<'a> Scan<'a> {
        fn skip_ws(&mut self) {
            while self.pos < self.bytes.len() && self.bytes[self.pos].is_ascii_whitespace() {
                self.pos += 1;
            }
        }

        fn keyword(&mut self, keyword: &str) -> bool {
            self.skip_ws();
            let end = self.pos + keyword.len();
            if end <= self.bytes.len()
                && self.bytes[self.pos..end].eq_ignore_ascii_case(keyword.as_bytes())
                && (end == self.bytes.len()
                    || !(self.bytes[end].is_ascii_alphanumeric() || self.bytes[end] == b'_'))
            {
                self.pos = end;
                true
            } else {
                false
            }
        }

        fn name(&mut self) -> Option<String> {
            self.skip_ws();
            let first = *self.bytes.get(self.pos)?;
            if matches!(first, b'"' | b'`') {
                let close = self.bytes[self.pos + 1..]
                    .iter()
                    .position(|&b| b == first)?
                    + self.pos
                    + 1;
                let name = String::from_utf8_lossy(&self.bytes[self.pos + 1..close]).into_owned();
                self.pos = close + 1;
                Some(name)
            } else if first == b'[' {
                let close = self.bytes[self.pos + 1..]
                    .iter()
                    .position(|&b| b == b']')?
                    + self.pos
                    + 1;
                let name = String::from_utf8_lossy(&self.bytes[self.pos + 1..close]).into_owned();
                self.pos = close + 1;
                Some(name)
            } else if first.is_ascii_alphabetic() || first == b'_' {
                let start = self.pos;
                while self.pos < self.bytes.len()
                    && (self.bytes[self.pos].is_ascii_alphanumeric() || self.bytes[self.pos] == b'_')
                {
                    self.pos += 1;
                }
                Some(String::from_utf8_lossy(&self.bytes[start..self.pos]).into_owned())
            } else {
                None
            }
        }
    }

    let mut scan = Scan {
        bytes: sql.as_bytes(),
        pos: 0,
    };
    if !scan.keyword("CREATE") {
        return None;
    }
    let _ = scan.keyword("UNIQUE");
    if !scan.keyword("INDEX") {
        return None;
    }
    if scan.keyword("IF") && !(scan.keyword("NOT") && scan.keyword("EXISTS")) {
        return None;
    }
    scan.name()?;
    if !scan.keyword("ON") {
        return None;
    }
    scan.name()?;
    scan.skip_ws();
    if scan.bytes.get(scan.pos) != Some(&b'(') {
        return None;
    }
    scan.pos += 1;
    let column = scan.name()?;
    let _ = scan.keyword("ASC");
    scan.skip_ws();
    if scan.bytes.get(scan.pos) != Some(&b')') {
        return None;
    }
    scan.pos += 1;
    scan.skip_ws();
    if scan.bytes.get(scan.pos) == Some(&b';') {
        scan.pos += 1;
    }
    scan.skip_ws();
    if scan.pos != scan.bytes.len() {
        return None;
    }
    Some(column)
}
