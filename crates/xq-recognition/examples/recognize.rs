//! 用法：cargo run -p xq-recognition --example recognize -- <图片> [模型] [ORT DLL]
//!
//! 输出识别到的棋盘（标准朝向，红方在上时保持原样）与 FEN。

use std::path::PathBuf;

use xq_core::{board_to_fen, validate_board};
use xq_recognition::Yolo11;

fn main() {
    let mut args = std::env::args().skip(1);
    let image_path = args.next().expect("usage: recognize <image> [model] [ort-dll]");
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let model = args
        .next()
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join("src/main/resources/model/yolov11.onnx"));
    let dll = args
        .next()
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join("target/ort/onnxruntime.dll"));

    let img = image::open(&image_path)
        .expect("failed to open image")
        .to_rgb8();
    println!("image: {}x{}", img.width(), img.height());

    let mut yolo = Yolo11::from_file(model, dll, 2).expect("failed to load model");
    match yolo.recognize(&img).expect("inference failed") {
        Some(recognized) => {
            let b = recognized.board;
            println!(
                "board: x={} y={} w={} h={} detections={}",
                b.x, b.y, b.w, b.h, recognized.detections
            );
            for row in &recognized.grid {
                println!("{}", row.iter().collect::<String>());
            }
            println!("fen: {}", board_to_fen(&recognized.grid, Some(true)));
            println!("valid: {}", validate_board(&recognized.grid));
        }
        None => println!("no board detected"),
    }
}
