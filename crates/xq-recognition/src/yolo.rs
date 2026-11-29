//! YOLO11 ONNX 推理与棋盘网格回归。
//!
//! 预处理、置信度阈值、NMS 与棋盘分格公式均与 Java 版
//! `Yolo11Model.processInput/processOutput`、`Yolo5Model.findBoardPosition/setBoard`
//! 保持一致。

use std::cmp::Ordering;
use std::path::Path;

use image::{imageops::FilterType, RgbImage};
use ort::session::Session;
use xq_core::{Grid, EMPTY};

use crate::{Error, Result};

pub const SIZE: usize = 640;
pub const CONFIDENCE: f32 = 0.5;
pub const NMS_IOU: f32 = 0.45;
pub const LABELS: [char; 15] = [
    'n', 'b', 'a', 'k', 'r', 'c', 'p', 'R', 'N', 'A', 'K', 'B', 'C', 'P', '0',
];

/// 一个检测框，`x`/`y` 为中心点，坐标位于原始图像。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Detection {
    pub label: char,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub confidence: f32,
}

/// 棋盘区域，左上角 + 宽高，坐标位于原始图像。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BoardRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

#[derive(Debug, Clone)]
pub struct RecognizedBoard {
    pub grid: Grid,
    pub board: BoardRect,
    pub detections: usize,
}

pub struct Yolo11 {
    _env: ort::environment::Environment,
    session: Session,
}

impl Yolo11 {
    pub fn from_file(
        model_path: impl AsRef<Path>,
        ort_dylib: impl AsRef<Path>,
        threads: usize,
    ) -> Result<Self> {
        let env = ort::init_from(ort_dylib)?.build()?;
        let mut builder = Session::builder(&env)?.with_intra_threads(threads.max(1))?;
        let session = builder.commit_from_file(model_path)?;
        Ok(Self {
            _env: env,
            session,
        })
    }

    pub fn detect(&mut self, img: &RgbImage) -> Result<Vec<Detection>> {
        if img.width() == 0 || img.height() == 0 {
            return Err(Error::Model("empty image".into()));
        }
        let (data, rate) = preprocess(img);
        let input = ort::value::Tensor::from_array((vec![1usize, 3, SIZE, SIZE], data))?;
        let outputs = self.session.run(ort::inputs!["images" => input])?;
        let (_shape, out) = outputs[0].try_extract_tensor::<f32>()?;
        postprocess(out, img.width(), img.height(), rate)
    }

    /// 对应 `Yolo11Model.findBoardPosition`（含棋子中心回归）。
    pub fn find_board_rect(&mut self, img: &RgbImage) -> Result<Option<BoardRect>> {
        let results = self.detect(img)?;
        Ok(find_board_position(&results))
    }

    /// 对应 `Yolo5Model.findChessBoard`：取最大棋盘框并逐子落格。
    pub fn recognize(&mut self, img: &RgbImage) -> Result<Option<RecognizedBoard>> {
        let results = self.detect(img)?;
        Ok(recognize_board(&results))
    }

    pub fn recognize_path(
        &mut self,
        path: impl AsRef<Path>,
    ) -> Result<Option<RecognizedBoard>> {
        let img = image::open(path)?.to_rgb8();
        self.recognize(&img)
    }
}

/// 等比缩放并居中灰边填充，返回 NCHW 数据与缩放率。
pub(crate) fn preprocess(img: &RgbImage) -> (Vec<f32>, f32) {
    let rate = SIZE as f32 / img.width().max(img.height()) as f32;
    let dest_w = ((img.width() as f32 * rate).round() as usize).clamp(1, SIZE);
    let dest_h = ((img.height() as f32 * rate).round() as usize).clamp(1, SIZE);
    let resized = image::imageops::resize(img, dest_w as u32, dest_h as u32, FilterType::Triangle);

    let margin_x = (SIZE - dest_w) / 2;
    let margin_y = (SIZE - dest_h) / 2;
    let mut data = vec![114.0f32 / 255.0; 3 * SIZE * SIZE];
    let plane = SIZE * SIZE;
    for y in 0..dest_h {
        for x in 0..dest_w {
            let px = resized.get_pixel(x as u32, y as u32);
            let idx = (y + margin_y) * SIZE + (x + margin_x);
            data[idx] = px[0] as f32 / 255.0;
            data[plane + idx] = px[1] as f32 / 255.0;
            data[2 * plane + idx] = px[2] as f32 / 255.0;
        }
    }
    (data, rate)
}

fn postprocess(output: &[f32], width: u32, height: u32, rate: f32) -> Result<Vec<Detection>> {
    let stride = 4 + LABELS.len();
    if output.len() < stride || output.len() % stride != 0 {
        return Err(Error::Model(format!(
            "unexpected output length {} (stride {stride})",
            output.len()
        )));
    }
    let size = output.len() / stride;
    let x_padding = (SIZE as f32 - width as f32 * rate) / 2.0;
    let y_padding = (SIZE as f32 - height as f32 * rate) / 2.0;

    let mut list = Vec::new();
    for i in 0..size {
        let mut max_class = 0.0f32;
        let mut max_index = 0usize;
        for c in 0..LABELS.len() {
            let v = output[(4 + c) * size + i];
            if v > max_class {
                max_class = v;
                max_index = c;
            }
        }
        if max_class > CONFIDENCE {
            list.push(Detection {
                label: LABELS[max_index],
                x: (output[i] - x_padding) / rate,
                y: (output[size + i] - y_padding) / rate,
                w: output[2 * size + i] / rate,
                h: output[3 * size + i] / rate,
                confidence: max_class,
            });
        }
    }
    Ok(nms(list))
}

/// 按类别的贪心 NMS，IoU 达到阈值的低分框被抑制。
pub(crate) fn nms(list: Vec<Detection>) -> Vec<Detection> {
    let mut results = Vec::new();
    for label in LABELS {
        let mut candidates: Vec<Detection> = list.iter().copied().filter(|d| d.label == label).collect();
        candidates.sort_by(|a, b| {
            b.confidence
                .partial_cmp(&a.confidence)
                .unwrap_or(Ordering::Equal)
        });
        while let Some(best) = candidates.first().copied() {
            results.push(best);
            candidates.retain(|d| box_iou(&best, d) < NMS_IOU as f64);
        }
    }
    results
}

fn box_iou(a: &Detection, b: &Detection) -> f64 {
    let inter = box_intersection(a, b);
    inter / (box_area(a) + box_area(b) - inter)
}

fn box_area(d: &Detection) -> f64 {
    d.w as f64 * d.h as f64
}

fn box_intersection(a: &Detection, b: &Detection) -> f64 {
    let w = overlap(a.x, a.w, b.x, b.w);
    let h = overlap(a.y, a.h, b.y, b.h);
    if w >= 0.0 && h >= 0.0 {
        w * h
    } else {
        0.0
    }
}

fn overlap(x1: f32, w1: f32, x2: f32, w2: f32) -> f64 {
    let l1 = x1 as f64 - w1 as f64 / 2.0;
    let l2 = x2 as f64 - w2 as f64 / 2.0;
    let left = l1.max(l2);
    let r1 = x1 as f64 + w1 as f64 / 2.0;
    let r2 = x2 as f64 + w2 as f64 / 2.0;
    let right = r1.min(r2);
    right - left
}

/// 对应 `Yolo5Model.findBoardPosition`。
pub(crate) fn find_board_position(results: &[Detection]) -> Option<BoardRect> {
    let mut board: Option<Detection> = None;
    for d in results {
        if d.label == '0' {
            let w = d.w as i32;
            let h = d.h as i32;
            match board {
                None => board = Some(*d),
                Some(b) => {
                    if w as f32 > b.w && h as f32 > b.h {
                        board = Some(*d);
                    }
                }
            }
        }
    }
    let board = board?;

    let mut piece_w = (board.w / 8.0) as f64;
    let mut piece_h = (board.h / 9.0) as f64;
    let mut i_sum0 = 0.0f64;
    let mut i_sum9 = 0.0f64;
    let mut j_sum0 = 0.0f64;
    let mut j_sum8 = 0.0f64;
    let mut i_count0 = 0usize;
    let mut i_count9 = 0usize;
    let mut j_count0 = 0usize;
    let mut j_count8 = 0usize;

    let mut pieces: Vec<(i32, i32, f32, f32)> = Vec::new();
    for d in results {
        if d.label == '0' {
            continue;
        }
        let left = board.x as f64 - (board.w / 2.0) as f64 - piece_w / 2.0;
        let top = board.y as f64 - (board.h / 2.0) as f64 - piece_h / 2.0;
        let j = ((d.x as f64 - left) / piece_w) as i32;
        let i = ((d.y as f64 - top) / piece_h) as i32;
        if !(0..=9).contains(&i) || !(0..=8).contains(&j) {
            continue;
        }
        if i == 0 {
            i_sum0 += d.y as f64;
            i_count0 += 1;
        } else if i == 9 {
            i_sum9 += d.y as f64;
            i_count9 += 1;
        }
        if j == 0 {
            j_sum0 += d.x as f64;
            j_count0 += 1;
        } else if j == 8 {
            j_sum8 += d.x as f64;
            j_count8 += 1;
        }
        pieces.push((i, j, d.x, d.y));
    }

    let mut center_x = board.x;
    let mut center_y = board.y;
    if i_count0 > 0 && i_count9 > 0 {
        center_y = ((i_sum9 / i_count9 as f64 + i_sum0 / i_count0 as f64) / 2.0) as f32;
    }
    if j_count0 > 0 && j_count8 > 0 {
        center_x = ((j_sum8 / j_count8 as f64 + j_sum0 / j_count0 as f64) / 2.0) as f32;
    }

    let mut w_sum = 0.0f64;
    let mut h_sum = 0.0f64;
    let mut w_count = 0i32;
    let mut h_count = 0i32;
    for a in 0..pieces.len() {
        for b in a + 1..pieces.len() {
            let p1 = pieces[a];
            let p2 = pieces[b];
            if p1.0 != p2.0 {
                h_sum += (p1.3 as f64 - p2.3 as f64).abs();
                h_count += (p1.0 - p2.0).abs();
            }
            if p1.1 != p2.1 {
                w_sum += (p1.2 as f64 - p2.2 as f64).abs();
                w_count += (p1.1 - p2.1).abs();
            }
        }
    }
    if w_count > 0 {
        piece_w = w_sum / w_count as f64;
    }
    if h_count > 0 {
        piece_h = h_sum / h_count as f64;
    }

    Some(BoardRect {
        x: (center_x as f64 - piece_w * 8.0 / 2.0) as i32,
        y: (center_y as f64 - piece_h * 9.0 / 2.0) as i32,
        w: (piece_w * 8.0) as i32,
        h: (piece_h * 9.0) as i32,
    })
}

/// 对应 `Yolo5Model.findChessBoard`（图片导入与 YOLO 直读共用）。
pub(crate) fn recognize_board(results: &[Detection]) -> Option<RecognizedBoard> {
    let mut board: Option<BoardRect> = None;
    for d in results {
        if d.label == '0' {
            let w = d.w as i32;
            let h = d.h as i32;
            match board {
                None => {
                    if w > 0 && h > 0 {
                        board = Some(BoardRect {
                            x: (d.x as f64 - w as f64 / 2.0) as i32,
                            y: (d.y as f64 - h as f64 / 2.0) as i32,
                            w,
                            h,
                        });
                    }
                }
                Some(b) => {
                    if w > b.w && h > b.h {
                        board = Some(BoardRect {
                            x: (d.x as f64 - w as f64 / 2.0) as i32,
                            y: (d.y as f64 - h as f64 / 2.0) as i32,
                            w,
                            h,
                        });
                    }
                }
            }
        }
    }
    let board = board?;

    let piece_w = board.w / 8;
    let piece_h = board.h / 9;
    let mut grid = [[EMPTY; 9]; 10];
    for d in results {
        if d.label == '0' {
            continue;
        }
        let j = ((d.x - (board.x - piece_w / 2) as f32) / piece_w as f32) as i32;
        let i = ((d.y - (board.y - piece_h / 2) as f32) / piece_h as f32) as i32;
        if !(0..=9).contains(&i) || !(0..=8).contains(&j) {
            continue;
        }
        grid[i as usize][j as usize] = d.label;
    }
    Some(RecognizedBoard {
        grid,
        board,
        detections: results.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};

    fn det(label: char, x: f32, y: f32, w: f32, h: f32, confidence: f32) -> Detection {
        Detection {
            label,
            x,
            y,
            w,
            h,
            confidence,
        }
    }

    #[test]
    fn nms_keeps_highest_and_suppresses_overlap() {
        let a = det('r', 100.0, 100.0, 40.0, 40.0, 0.9);
        let b = det('r', 102.0, 101.0, 40.0, 40.0, 0.8);
        let c = det('r', 200.0, 100.0, 40.0, 40.0, 0.7);
        let other = det('R', 100.0, 100.0, 40.0, 40.0, 0.6);
        let out = nms(vec![a, b, c, other]);
        assert_eq!(out.len(), 3);
        assert_eq!(out[0].label, 'r');
        assert!((out[0].confidence - 0.9).abs() < 1e-6);
        assert_eq!(out[1].confidence, 0.7);
        assert_eq!(out[2].label, 'R');
    }

    #[test]
    fn board_position_recovers_grid_from_piece_centers() {
        let mut results = vec![det('0', 350.0, 400.0, 320.0, 360.0, 0.95)];
        let pieces = [
            ('r', 0, 0),
            ('n', 0, 1),
            ('k', 0, 4),
            ('r', 0, 8),
            ('R', 9, 0),
            ('A', 9, 3),
            ('K', 9, 4),
            ('R', 9, 8),
            ('c', 2, 1),
            ('C', 7, 7),
        ];
        for (label, i, j) in pieces {
            results.push(det(label, 190.0 + j as f32 * 40.0, 220.0 + i as f32 * 40.0, 40.0, 40.0, 0.9));
        }
        let rect = find_board_position(&results).expect("board found");
        assert_eq!(rect, BoardRect { x: 190, y: 220, w: 320, h: 360 });
    }

    #[test]
    fn recognize_board_maps_pieces_to_cells() {
        let mut results = vec![det('0', 350.0, 400.0, 320.0, 360.0, 0.95)];
        results.push(det('K', 190.0 + 4.0 * 40.0, 220.0 + 9.0 * 40.0, 40.0, 40.0, 0.9));
        results.push(det('k', 190.0 + 4.0 * 40.0, 220.0, 40.0, 40.0, 0.9));
        results.push(det('P', 190.0, 220.0 + 6.0 * 40.0, 40.0, 40.0, 0.9));
        results.push(det('p', 190.0 + 8.0 * 40.0, 220.0 + 3.0 * 40.0, 40.0, 40.0, 0.9));
        results.push(det('R', 400.0, 400.0, 40.0, 40.0, 0.9));

        let recognized = recognize_board(&results).expect("board found");
        assert_eq!(recognized.board, BoardRect { x: 190, y: 220, w: 320, h: 360 });
        assert_eq!(recognized.grid[9][4], 'K');
        assert_eq!(recognized.grid[0][4], 'k');
        assert_eq!(recognized.grid[6][0], 'P');
        assert_eq!(recognized.grid[3][8], 'p');
        let cols: Vec<char> = recognized.grid[4].to_vec();
        assert!(cols.iter().all(|&c| c == EMPTY));
    }

    #[test]
    fn recognize_without_board_box_returns_none() {
        let results = vec![det('r', 100.0, 100.0, 40.0, 40.0, 0.9)];
        assert!(recognize_board(&results).is_none());
        assert!(find_board_position(&results).is_none());
    }

    #[test]
    fn preprocess_letterboxes_with_gray_padding() {
        let img = RgbImage::from_pixel(1280, 720, Rgb([255, 0, 0]));
        let (data, rate) = preprocess(&img);
        assert_eq!(data.len(), 3 * SIZE * SIZE);
        assert!((rate - 0.5).abs() < 1e-6);
        let plane = SIZE * SIZE;
        assert!((data[0] - 114.0 / 255.0).abs() < 1e-6);
        assert!((data[plane] - 114.0 / 255.0).abs() < 1e-6);
        let margin_y = (SIZE - 360) / 2;
        let center = (margin_y + 180) * SIZE + 320;
        assert!((data[center] - 1.0).abs() < 1e-6);
        assert!((data[plane + center]).abs() < 1e-6);
    }
}
