//! 棋盘图像识别，语义对齐 Java 版 `Yolo11Model` / `Yolo5Model`。
//!
//! 依赖 ONNX Runtime 1.19.2 动态库（`load-dynamic`），不参与链接。

mod yolo;

pub use yolo::{BoardRect, Detection, RecognizedBoard, Yolo11};

use std::fmt;

#[derive(Debug)]
pub enum Error {
    Dll(ort::LoadDynamicError),
    Ort(String),
    Image(image::ImageError),
    Model(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Dll(e) => write!(f, "加载 ONNX Runtime 失败：{e}"),
            Error::Ort(e) => write!(f, "ONNX Runtime 调用失败：{e}"),
            Error::Image(e) => write!(f, "读取图像失败：{e}"),
            Error::Model(e) => write!(f, "模型输出异常：{e}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<ort::LoadDynamicError> for Error {
    fn from(e: ort::LoadDynamicError) -> Self {
        Error::Dll(e)
    }
}

impl<R> From<ort::Error<R>> for Error {
    fn from(e: ort::Error<R>) -> Self {
        Error::Ort(e.to_string())
    }
}

impl From<image::ImageError> for Error {
    fn from(e: image::ImageError) -> Self {
        Error::Image(e)
    }
}

pub type Result<T> = std::result::Result<T, Error>;
