# TCHESS Tauri 迁移 TODO

> 约定：每完成一项把 `[ ]` 改为 `[x]`，并写清验证方式；详细实现记录见 `docs/superpowers/plans/`。
> 权威性：`src/main/java` 与 `pom.xml` 只读，Java 行为是验收基准；规则/记谱只存在于 `xq-core`。

## 全局门槛（每个里程碑收尾时复核）

- `cargo test --workspace` 全绿（含 Java 差分 fixtures）
- `npm run build`（vue-tsc + vite）通过
- `npm run tauri dev` 真实窗口验证；涉及引擎时关闭应用后无残留进程
- 不执行 git commit / push（由项目所有者提交）

## M0 脚手架 ✅ 2026-11-29

- [x] Tauri 2 + Vue 3 + TS + Vite 工作区（`crates/xq-core`、`src-tauri`、`web`），单实例窗口
- 验收：`npm run tauri dev` 起窗口；`cargo check --workspace`、`npm run build` 通过

## M1 规则与棋盘 ✅ 2026-11-29

- [x] M1a `xq-core` 规则内核（走子生成/合法性/将军/将死/中文记谱）+ Java 差分 fixtures
- [x] M1b Canvas 棋盘渲染与鼠标走子（选中、最近一步、送将拦截、将死、重新开始）
- 验收：差分测试全绿；人工双面完整对弈可走完；界面与 Java 版棋盘一致（截图核对）

## M2 引擎

- [x] M2a 引擎管理 + 实时分析 2026-11-29
  - UCI/UCCI 探测、配置持久化（`engines.json`）、添加/删除/切换
  - 实时 `info` 流：深度/分数/NPS/时间/MultiPV/中文 PV；棋盘最佳着法箭头
  - 验收：Pikafish 真机 3 路分析、走子自动重分析、停止/退出无残留进程
- [x] M2b 自动对弈 + 思考设置 2026-11-29
  - 引擎执红/执黑，`bestmove` 驱动自动走子；思考模式：固定时间/固定深度/固定节点/无限（立即走子）
  - 验收：Pikafish 真机多回合人机对弈至将死；四种思考模式生效；轮引擎时棋盘锁定、停手可控、分析↔对弈切换无错招
- [x] M2c 比分图 2026-11-29
  - 侧栏底部「局势图」Canvas 曲线：rank-1 评分按红方视角采集（将杀 ±(30000−步数)），Java 三段坐标（±333/±900/±9999），悬停显示步数与分数
  - 验收：曲线数值与引擎第 1 路一致（黑走取反已核对）；走子实时更新；重开清空；点击跳转留待 M4 棋谱树

## M3 开局库

- [x] M3a 本地库完整对等 2026-11-29
  - `crates/xq-formats`：XQB（私有位图 key + 镜像）、冰河 OBK（自研 bhobk 读取器）、PF 三种本地库；Zobrist/vmove 逐位对齐 Java
  - 四种选招策略（最佳分数/最佳胜率/正分随机/全随机）；各库先排序再按库序拼接；脱谱即停查本地库
  - Tauri `books.json` 持久化与 `book_*` 命令；`engine_analyze` 查库快速通道（库延迟、脱谱步数、无限分析不取库招、停止/重开可取消待发库招）
  - 侧栏「开局库」面板：启用开关、添加/移除、策略/脱谱/延迟设置、库招列表、双击走子
  - 验收：`cargo test -p xq-formats` Java 差分 5 项全绿（Zobrist、vmove、XQB key、逐库结果、合并顺序）；真实窗口待下列人工清单
- [ ] PGN 开局库
- [ ] 云库（可选，网络不可用时降级）
- 验收：相同局面下库招与 Java 版一致（差分脚本核对）

## M4 棋谱

- [x] M4a 棋谱内核 + PGN 读写 2026-11-29（本轮不含 UI）
  - `xq-core::notation::cn_to_step`：中文记谱反解（前/中/后、一二三四五、ASCII→全角、按兵种落点），与 `XiangqiUtils.translateCnMove` 对齐
  - `xq-formats::manual`：`ManualRecord`/`ChessManual` 树模型；PGN 解析（标签、备注、步数、结果、无 FEN 补初始 FEN、` r `→` w `）；中文模式主链反解、ICCS 模式 DFS 全树翻译
  - 编码探测 UTF-8→GBK→ISO-8859-1（BOM 优先且保留 BOM 字符，复刻 Java 怪癖）；写出固定标签序、`null` 元数据、`\r\n`、UTF-8
  - Java fixtures：`tools/fixture-gen/PgnFixtureGen.java`（最小 ChessBoard 桩规避 JavaFX 初始化）+ `manual.json`、7 个 PGN 样本；BOM 样本记录 Java NPE，Rust 侧安全跳过非法记谱
  - 验收：`cargo test --workspace` 80 项全绿（含 PGN 差分 4 项：cnMoves、逐文件树/保存文本、BOM 安全解析、分支只写主链）；`npm run build` 绿
- [x] M4b1 打开与回放 2026-11-29（只读）
  - 后端 `manual_open`（主链视图：元数据、FEN、节点 id/mv/cn/remark；主链含无法解析着法返回 `unparsed_moves`）与 `manual_position`（按着法序列回放局面，非法着法/送将报错）
  - 侧栏「棋谱」面板：打开 PGN、主链着法列表（步号/中文/备注）、首/上/下/末与点击回放、当前步高亮与自动滚动；回放时棋盘只读、自动对弈停止、引擎分析同步当前局面、开局库面板临时收起
  - 验收：`cargo test --workspace` 86 项全绿（`tchess` 新增 5 项：主链解析、BOM 拒绝、初始/黑先回放、非法与送将）；`npm run build` 绿；`npm run tauri dev` 启动无运行时错误；真实窗口点选夹具 PGN 回放留待人工核对
- [x] M4b2a 记谱 + 保存 PGN 2026-11-29
  - `xq-formats::manual::build_linear`：起始 FEN + 着法序列重建主链，中文记谱按走子前局面生成；Tauri `manual_save` 写出 PGN（临时文件回读测试）
  - 侧栏「棋谱」当前对局行：步数、未保存/已保存、保存/另存为（自动补 `.pgn` 扩展名）；重新开始重置记录
  - 浏览棋谱时快照原对局（局面、历史、比分、引擎执子），关闭后恢复；浏览期间不记录当前对局
  - 验收：`cargo test --workspace` 91 项（90 通过 + 1 忽略）；`npm run build` 绿；`npm run tauri dev` 启动无运行时错误；真实窗口保存/读回待人工核对
- [x] M4b2a 补充：棋谱两列着法表 2026-11-29
  - 回放与当前对局统一为「行号 | 红方 | 黑方」两列网格，顶部「开始」行；红方着法红色加粗，当前步描边高亮（对局取最后一步）
  - 新增 Tauri `manual_annotate`（复用 `build_linear` 主链中文记谱）为对局历史生成逐步记谱；`historyVersion` 驱动刷新，回放浏览期间不刷新
  - 验收：`cargo test --workspace` 94 项（93 通过 + 1 忽略）；`npm run build` 绿；`npm run tauri dev` 启动无运行时错误；真实窗口布局留待人工核对
- [x] M4b3 界面重构：工具栏 / 导航条 / 引擎双侧 2026-11-29
  - 顶部 `tool-buttons-container tool-buttons-container--labels` 工具栏：新局、导入、保存/另存为、引擎执红/执黑、分析、立即出着（图标+文字、激活/禁用态）；侧栏与棋谱面板中的同类按钮移除
  - 棋盘下方导航条：局面标签（当前对局步数 / 第 X / Y 步）与首/上/下/末按钮，打开棋谱后可用
  - 引擎由单一 `engineSide` 改为 `engineRed` / `engineBlack` 双开关，可同时开启（单引擎自对弈）；窗口默认高度 860 → 960、最小 900
  - 验收：`cargo test --workspace` 94 项（93 通过 + 1 忽略）；`npm run build` 绿；`npm run tauri dev` 启动无运行时错误；内置浏览器 + IPC 桩核对工具栏/导航条/双侧同时激活；真实引擎自对弈与完整窗口布局留待人工核对
- [ ] M4b2b 备注编辑、分支树、自动保存（时间戳备份）
- [ ] XQF、CBR、TXQ 读写
- 验收：Java 版样本全部可读；保存文件用 Java 版可读回

## M5 识别与连线

- [ ] 图片识局（YOLO + 模板匹配）
- [ ] 截屏 + 前台/后台连线自动走棋
- 验收：常见平台自动走棋稳定

## M6 发布

- [ ] NSIS 安装包 / 便携包
- [ ] 自动更新与使用文档
- 验收：可替换旧版发布

## 当前状态

已完成：M0、M1a、M1b、M2a、M2b、M2c、M3a、M4a、M4b1、M4b2a（含两列着法表补充）、M4b3。
进行中：无。
下一步：M4b1/M4b2a/M4b3/M3a 真实窗口人工核对（夹具见 `crates/xq-formats/tests/fixtures/`）；M4b2b 备注编辑/分支/自动保存与 XQF/CBR/TXQ 待开；PGN 库/云库按需再开。
