//! 中国象棋引擎（UCI/UCCI）进程封装与协议解析。

pub mod protocol;
pub mod session;

pub use protocol::{
    parse_bestmove, parse_info, parse_option, valid_move, BestMove, EngineOption, Info, Protocol,
};
pub use session::{engine_log_enabled, probe, EngineSession, Probe};
