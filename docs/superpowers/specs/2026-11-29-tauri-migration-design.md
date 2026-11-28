# TCHESS 迁移 Tauri（v3.0）设计文档

- 日期：2026-11-29
- 状态：已确认（用户批准，开始实施）
- 范围：JavaFX（v2.x）→ Tauri 2 + Vue 3 + TypeScript 的全量重写

## 1. 目标与决策

将现有 JavaFX 中国象棋界面（TCHESS v2.0，约 18k 行 Java/FXML/CSS）迁移为 Tauri 桌面应用。

已确认的决策：

| 决策点 | 结论 |
|---|---|
| 迁移策略 | 全量 Rust 重写，不保留 Java sidecar |
| 第一期范围 | 核心玩法优先：对弈/分析、棋盘交互、棋谱、开局库、配置；连线与图片识局放第二期（M5） |
| 平台 | Windows 优先；macOS/Linux 后续里程碑 |
| 数据兼容 | 棋谱/开局库/自定义棋盘样式（ui/）兼容；旧 Java 序列化配置做尽力而为导入，失败则默认配置 |
| 前端栈 | Vue 3 + TypeScript + Vite + Pinia；棋盘用 Canvas 2D 绘制 |

非目标（本次迁移不做）：

- 不重构既有功能语义（规则、记谱、库招策略必须与 v2.x 行为一致）
- 不在第一里程碑支持 macOS/Linux 原生窗口控制与连线
- 不迁移 Java 版界面偏好（窗口位置等允许重置）

## 2. 总体架构

Tauri 2 应用，前端薄、后端厚：

- 前端（web/）：Canvas 棋盘、面板、对话框、主题；不承载领域逻辑。
- Rust（crates/*）：规则引擎、棋谱/开局库解析、UCI/UCCI 进程管理、识别与连线（二期）。
- src-tauri：Tauri 壳，只放命令、事件、状态与配置的编排。
- 通信：Tauri commands（请求/响应）+ events（引擎思考流、连线识别结果等）。

### 2.1 Cargo workspace 组织（方案 A，已选定）

```
public-Xiangqi/
├─ package.json / vite.config.ts / tsconfig.json
├─ web/                      # Vue 3 前端
│  ├─ index.html
│  └─ src/ (components, stores, services, styles, assets)
├─ crates/
│  ├─ xq-core/               # 规则、FEN↔棋盘、走法/将杀、中文记谱、Zobrist
│  ├─ xq-formats/            # PGN/XQF/CBR/TXQ 棋谱；OBK/XQB/PGN 开局库；云库客户端（M3/M4）
│  ├─ xq-engine/             # UCI/UCCI 进程管理与输出解析（M2）
│  └─ xq-input/              # YOLO(ort)+模板匹配+截屏+注入+全局钩子（M5）
├─ src-tauri/                # Tauri 壳：commands / events / state / capabilities
│  └─ resources/model/yolov11.onnx （从现有资源复制）
└─ docs/superpowers/
```

Java 源码保持原位（冻结为 2.x 维护线），迁移工作在新分支 `tauri/v3` 上进行。

## 3. 模块映射

| Java 模块 | 目标 | 关键依赖 |
|---|---|---|
| enginee/Engine.java（UCI/UCCI 进程协议） | crates/xq-engine | tokio、serde |
| util/XiangqiUtils、board/ChessBoard、util/ZobristUtils | crates/xq-core | 纯逻辑，无第三方 |
| manual/*（PGN/XQF/CBR/TXQ） | crates/xq-formats | encoding_rs（GBK） |
| openbook/*（OBK/XQB/PGN/云库） | crates/xq-formats | rusqlite（bundled）、reqwest |
| recognition/*、yolo/* | crates/xq-input | ort（onnxruntime）、image |
| linker/*、mouse/*、jna/* | crates/xq-input | xcap、enigo、rdev、windows-rs |
| config/Properties（Java 序列化） | src-tauri + serde_json | 最小 Java 序列化读取器（仅已知类图） |
| 剪贴板/文件对话框/音效/单实例/置顶 | Tauri 插件与前端 API | clipboard-manager、dialog、AudioContext、single-instance |

## 4. IPC 契约（第一版）

commands（示意）：

- config.get / config.set(patch)
- engine.add(path) -> EngineInfo；engine.remove(id)
- engine.start(id, threads, hash) / engine.stop(id)
- engine.analyze(id, { fen, moves, mode: time|depth|nodes|infinite, value })
- engine.move_now(id)
- book.query({ fen, redToMove, stepNo }) -> BookHit[]
- manual.open(path) -> ManualTree；manual.save(tree, path, format)
- recognize.image(path|bytes) -> { fen, confidence }（M5）
- link.pick_target() / link.start(opts) / link.stop()（M5）

events：engine:think(ThinkData)、engine:bestmove、engine:log、link:board、link:status、manual:autosaved。

状态：src-tauri 用 `tauri::State` 持有引擎注册表、当前对局与会话状态；错误统一 thiserror 枚举回传。

## 5. 数据与迁移

- 配置：`%APPDATA%/TCHESS/config.json`；便携模式：exe 旁存在 config.json 时优先。
- 旧配置：首次启动尝试解析旧 `properties`（Java 序列化，仅 Properties/EngineConfig 类图），导入引擎列表与库路径；任何失败都降级为默认配置，不阻塞启动。
- 资产兼容：棋谱/开局库为用户文件；自定义棋盘样式沿用 `ui/` 目录格式；棋谱自动保存目录默认 `~/TCHESS自动保存棋谱`。

## 6. 里程碑与验收

| 里程碑 | 内容 | 验收标准 |
|---|---|---|
| M0 脚手架 | Tauri2+Vue3+TS、workspace、CI、单实例、日志 | dev 起窗口；vite build 与 cargo check 通过；CI 产出 NSIS 包 |
| M1 规则与棋盘 | xq-core 全量移植 + Canvas 棋盘 + 局面编辑 + FEN 复制粘贴 | 人工双面完整对弈；与 Java 版差分测试全绿 |
| M2 引擎 | 引擎管理/对弈/分析/思考细节/比分图/时间设置 | 真实引擎完成对弈与分析 |
| M3 开局库 | OBK/XQB/PGN 本地库 + 云库 + 策略 | 相同局面库招与 Java 版一致 |
| M4 棋谱 | PGN→XQF→CBR→TXQ 读写、棋谱树/回放/自动保存 | Java 版样本全部可读；保存文件 Java 版可读回 |
| M5 识别与连线 | 图片识局；Windows 前台/后台连线 | 常见平台自动走棋稳定 |
| M6 发布 | 安装包/便携包/自动更新/文档 | 可替换旧版发布 |

估算：核心 MVP（M0–M4+M6）约 40–55 人日；含连线约 55–80 人日。

## 7. 测试策略

- 差分测试（关键）：用 Java 版一次性生成 golden fixtures（FEN 互转、记谱翻译、库招查询、各格式棋谱解析结果），Rust 侧 cargo test 对拍。
- Rust 单元测试：每个 crate 独立测试；引擎测试使用假引擎（脚本回放协议输出）。
- 前端：Vitest 测 stores/composables；E2E 用 tauri-driver 冒烟（可选）。

## 8. 风险与应对

| 风险 | 应对 |
|---|---|
| 连线识别跨平台差异（最难） | 一期仅 Windows 前台模式；模板校准 + YOLO 双通道；宏观后续再扩 |
| 高分屏 DPI 坐标换算 | 封装逻辑像素↔物理像素转换；截图坐标单独处理 |
| WebView2 依赖 | Win10+ 通常内置；安装器静默引导 |
| XQF/CBR GBK 二进制格式 | encoding_rs + 往返测试 |
| 旧配置迁移失败 | 降级默认配置，不阻塞启动 |
| 分支协作 | master 冻结为 2.x 维护线；迁移在 tauri/v3 分支；对齐后切换 |

## 9. 后续步骤

1. writing-plans 生成 M0/M1 实施计划
2. M0 脚手架落地并验证构建
3. M1 先移植 xq-core 与差分 fixtures，再做 Canvas 棋盘
